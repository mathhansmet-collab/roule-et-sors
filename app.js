/* =====================================================================
   Roule & Sors — app.js
   Guide des sorties et balades accessibles en fauteuil roulant.
   Vanilla JS (module ES), aucune étape de build : prêt pour GitHub Pages.
   ===================================================================== */

/* ---------------------------------------------------------------------
   1. CONFIGURATION — à modifier ici
   --------------------------------------------------------------------- */

// Clé API OpenAgenda (gratuite) : openagenda.com → votre profil → « Paramètres » → « Clé API ».
// Laisser vide = MODE DÉMO (6 événements fictifs autour d'Angers).
const OPENAGENDA_API_KEY = 'oa_pk_LjZOfYgQNxDlbYPZUtRbrBAkSyWJTeWqRDcUGFFpBtqiQKBRWxzyXfmZPIyjftkK';

// L'API OpenAgenda v2 lit les événements AGENDA PAR AGENDA : il faut l'UID de l'agenda.
// Il apparaît dans l'URL d'export ou dans « Paramètres de l'agenda » (ex : 12345678).
// Choisissez un agenda qui couvre votre territoire (ville, département, salle…).
// Plusieurs agendas sont lus et fusionnés (doublons supprimés). Ajoutez-en ici.
const OPENAGENDA_AGENDA_UIDS = [
  '16676449', // Agenda de la Région des Pays de la Loire (couvre Angers : Centre de Congrès, Grand Théâtre…)
  '19009844', // Angers Nantes Opéra
  '15841399', // Domaine national du château d'Angers (expos)
  '29592741', // Le Chabada (vide pour l'instant, lu au cas où la salle publie)
  '72884031', // Agenda Culture et Patrimoine de la Région des Pays de la Loire
];
const OPENAGENDA_AGENDA_UID = OPENAGENDA_AGENDA_UIDS[0];

// Annuaire « Bars & salles » : OpenStreetMap via l'API Overpass (gratuite, sans clé).
// Plusieurs serveurs : si l'un est saturé (erreur 502/504 ou trop lent), on essaie le suivant.
// [Maintenance 06/12/2026] Miroirs testés depuis le site : overpass-api.de ne répondait plus (délai dépassé),
// private.coffee et dresel.systems répondaient en < 1 s. Ajout de dresel.systems (déjà utilisé par GPS PMR)
// et mémorisation du dernier serveur qui a répondu (voir overpassOrder) pour ne plus attendre un serveur en panne.
// [18/12/2026] Ordre revu d'après les mesures depuis le site : dresel.systems répond en ~4 s pour 475 restaurants,
// overpass-api.de dépasse encore le délai (ERR_TIMED_OUT) : il passe en dernier.
const OVERPASS_URLS = [
  'https://ovp.dresel.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
// Ordre d'essai : le dernier serveur qui a répondu passe en tête (mémorisé 6 h dans localStorage).
const OVERPASS_GOOD_KEY = 'rs:overpassGood';
function overpassOrder(list) {
  let good = null;
  try { const g = JSON.parse(localStorage.getItem(OVERPASS_GOOD_KEY)); if (g && Date.now() - g.t < 6 * 3600e3) good = g.url; } catch { /* navigation privée */ }
  return good && list.includes(good) ? [good, ...list.filter((u) => u !== good)] : list;
}
function overpassRemember(url) {
  try { localStorage.setItem(OVERPASS_GOOD_KEY, JSON.stringify({ url, t: Date.now() })); } catch { /* quota */ }
}
const PLACES_CACHE_HOURS = 24;

// true  = n'afficher QUE les événements que l'organisateur a déclarés accessibles (accessibility[]=mi)
// false = afficher tout, en signalant « Accessibilité non déclarée » quand l'organisateur n'a rien coché
//         (recommandé : peu d'organisateurs remplissent ce champ, la liste serait souvent vide)
const OPENAGENDA_ONLY_DECLARED = false;

const DEFAULT_CITY = 'Angers';

// Votre application « GPS PMR — France » (chemin relatif : même site GitHub Pages,
// https://mathhansmet-collab.github.io/GPS_PMR/ — l'appli s'ouvre dans un nouvel onglet).
const GPS_PMR_URL = 'https://mathhansmet-collab.github.io/GPS_PMR/'; // absolu : fonctionne aussi depuis l'appli installée

// Supabase (optionnel) : laisser vide = tout est stocké localement (localStorage).
// Pour activer le partage global : exécuter supabase.sql dans votre projet, puis renseigner :
const SUPABASE_URL = 'https://mhlklrhekeewclpbmski.supabase.co'; // projet « gps-pmr » (tables rs_*)
const SUPABASE_ANON_KEY = 'sb_publishable_oVRTmpdTyUGgLEg48Z_kVw_0mz8gjWZ'; // clé publishable : publique par conception, protégée par RLS

// Nombre de confirmations « testé sur place » pour obtenir le badge communauté.
const CONFIRMATIONS_FOR_COMMUNITY_BADGE = 1;

/* ---------------------------------------------------------------------
   2. PASSERELLE GPS PMR
   ---------------------------------------------------------------------
   Lien ouvert : ../GPS_PMR/?dest_lat=LAT&dest_lon=LON&dest_name=NOM&dest_addr=ADRESSE

   Côté GPS PMR, pmrHandleSharedLink() (index.html) lit ces paramètres au
   chargement de la carte, pré-remplit le champ « Destination », nettoie l'URL
   puis lance routeTo(lat, lon, nom) depuis la position de l'utilisateur, avec
   SES réglages fauteuil. (L'ancien format ?i=LAT,LON&n=NOM reste compris.)
   5 décimales suffisent (~1 m) ; GPS PMR tronque le nom à 60 caractères.
   --------------------------------------------------------------------- */
// Profil fauteuil actif (« Mon équipement », mémorisé) → paramètre profile de GPS PMR
const GPS_PROFILES = { manuel: 'manual', assist: 'assist', elec: 'electric' };
const userProfile = () => GPS_PROFILES[state.equip] || '';

// URL riche : ?lat=…&lon=…&name=…&addr=…&profile=manual|assist|electric&parking=LAT,LON|libellé
function gpsUrl(lat, lon, name, addr, parking, from = null) {
  const q = new URLSearchParams({
    lat: (+lat).toFixed(5),
    lon: (+lon).toFixed(5),
    name: String(name || 'Destination').slice(0, 80),
  });
  if (addr) q.set('addr', String(addr).slice(0, 120));
  const profile = userProfile();
  if (profile) q.set('profile', profile);
  if (parking) q.set('parking', String(parking).slice(0, 160));
  // Point de départ : « gps » (position en direct, défaut de GPS PMR) ou « lat,lon|libellé » (adresse saisie)
  if (from?.lat != null) q.set('from', `${(+from.lat).toFixed(5)},${(+from.lon).toFixed(5)}|${String(from.label || 'Départ').slice(0, 80)}`);
  else if (from === 'gps') q.set('from', 'gps');
  const sep = GPS_PMR_URL.includes('?') ? '&' : '?';
  return `${GPS_PMR_URL}${sep}${q.toString()}`;
}

// Parking PMR renseigné sur la fiche : « lat,lon|libellé » si on a sa position, sinon le libellé seul
function parkingFor(item, k) {
  if (k === 'walk') {
    const p = item.parking || {};
    if (Number.isFinite(+p.lat) && Number.isFinite(+p.lon) && p.lat !== null) return `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}|${p.label || 'Parking PMR'}`;
    return p.label && !/non renseign/i.test(p.label) ? p.label : '';
  }
  if (k === 'resto') return item.a11y?.parking === 'oui' ? 'Parking PMR sur place (acceslibre)' : '';
  return item.parking?.label || '';
}

// Destination GPS d'une fiche (événement, lieu ou balade) : coordonnées, nom affiché, adresse.
function destFor(item) {
  if (!item) return null;
  const k = kindOf(item);
  const lat = item.lat, lon = item.lon;
  const ok = lat !== null && lat !== undefined && lat !== '' && Number.isFinite(+lat) && Number.isFinite(+lon);
  let name, addr;
  if (k === 'walk') { name = `Départ : ${item.title}`; addr = item.city || ''; }
  else if (k === 'place') { name = item.title; addr = [item.address, item.city].filter(Boolean).join(', '); }
  else { name = item.venue || item.title; addr = [item.address, item.city].filter(Boolean).join(', '); }
  return { ok, lat, lon, name: name || 'Destination', addr, parking: parkingFor(item, k) };
}

/* ---------------------------------------------------------------------
   3. OUTILS
   --------------------------------------------------------------------- */
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const ls = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / navigation privée */ } },
};

const fmtDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fmtFull = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function at(base, addDays, h, m = 0) { const d = new Date(base); d.setDate(d.getDate() + addDays); d.setHours(h, m, 0, 0); return d; }
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

function weekendRange(now = new Date()) {
  const day = now.getDay(); // 0 = dimanche
  const fri = new Date(now);
  if (day === 5 || day === 6 || day === 0) fri.setDate(now.getDate() - ((day + 2) % 7));
  else fri.setDate(now.getDate() + (5 - day));
  fri.setHours(18, 0, 0, 0);
  const sun = new Date(fri); sun.setDate(fri.getDate() + 2); sun.setHours(23, 59, 59, 999);
  return [fri, sun];
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

/* [Accessibilité clavier] Remplace le contenu d'une liste de cartes sans perdre la place de l'utilisateur :
   l'agenda, les lieux et les avis arrivent en plusieurs fois et redessinent la liste. Sans cela, la carte active
   disparaît du DOM, le focus retombe en haut de la page et il faut refaire tout le chemin au Tab. */
function setListHtml(box, html) {
  const active = box.contains(document.activeElement) ? document.activeElement : null;
  const card = active?.closest('.place-wrap')?.querySelector('a.card') || active;
  const href = card?.getAttribute('href');
  box.innerHTML = html;
  if (href) cardByHref(href, box)?.focus({ preventScroll: true });
}
const cardByHref = (href, root = $('#main')) => [...root.querySelectorAll('a[href^="#"]')]
  .find((a) => a.getAttribute('href') === href && a.offsetParent) || null;

// À la fermeture d'une fiche : retour sur la carte d'origine, même redessinée ; à défaut (carte retirée par un filtre), sur le compteur
function restoreCardFocus(el) {
  if (!el) return;
  if (el.isConnected) { el.focus?.(); return; }
  const card = cardByHref(el.getAttribute?.('href') || '');
  if (card) { card.focus(); return; }
  const count = $$('#main .count').find((c) => c.offsetParent);
  if (!count) return;
  count.tabIndex = -1;
  count.addEventListener('blur', () => count.removeAttribute('tabindex'), { once: true });
  count.focus();
}

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
}
const DEVICE_ID = ls.get('rs:device', null) || (() => { const id = uuid(); ls.set('rs:device', id); return id; })();

const CATS = {
  concert: { label: 'Concert', emoji: '🎸', g: ['#5b2bff', '#ff4fa0'] },
  soiree: { label: 'Soirée', emoji: '🪩', g: ['#ff4fa0', '#ff9f1c'] },
  festival: { label: 'Festival', emoji: '🎪', g: ['#00b4d8', '#7b2ff7'] },
  expo: { label: 'Expo', emoji: '🖼️', g: ['#2b9348', '#00b4d8'] },
  sport: { label: 'Sport', emoji: '⚽', g: ['#003049', '#d62828'] },
  spectacle: { label: 'Spectacle', emoji: '🎭', g: ['#6a040f', '#e85d04'] },
  autre: { label: 'Sortie', emoji: '✨', g: ['#3a0ca3', '#4cc9f0'] },
};

const LEVELS = {
  manuel: { label: 'Fauteuil manuel seul', short: '♿ Manuel OK', rank: 1 },
  assist: { label: 'Fauteuil + 3e roue / assistance', short: '🦾 3e roue / assistance', rank: 2 },
  elec: { label: 'Électrique / tout-terrain', short: '⚡ Électrique / TT', rank: 3 },
  joelette: { label: 'Joëlette : fauteuil tout-terrain porté par des accompagnateurs', short: '🦽 Joëlette', rank: 4 },
  inconnu: { label: 'Accessibilité à vérifier (revêtement mal renseigné)', short: '❓ À vérifier', rank: 8 },
  non: { label: 'Non adapté au fauteuil', short: '⛔ Non adapté', rank: 9 },
};
const levelCls = (l) => ({ manuel: 'ok', assist: 'info', elec: 'warn', joelette: 'info', inconnu: 'warn', non: 'no' }[l] || 'warn');

/* ---------------------------------------------------------------------
   4. DONNÉES DE DÉMONSTRATION
   Les infos d'accessibilité ci-dessous sont FICTIVES (pour tester l'app).
   Coordonnées approximatives.
   --------------------------------------------------------------------- */
function demoEvents() {
  const now = new Date();
  const toSat = (6 - now.getDay() + 7) % 7; // samedi qui vient (0 si on est samedi)
  return [
    {
      id: 'demo-chabada', category: 'concert', title: 'Électro Live — Soirée club',
      start: at(now, 0, 20, 30), end: at(now, 0, 23, 59),
      venue: 'Le Chabada', address: '56 boulevard du Doyenné', city: 'Angers', lat: 47.4834, lon: -0.5305,
      price: '15 € — accompagnant gratuit', ticketUrl: '',
      pmr: { stage: 'oui', toilets: 'oui', companionFree: true },
      description: 'Live électro et DJ sets jusqu\'à minuit. Plateforme surélevée côté régie.',
      seedConfirmations: 2,
    },
    {
      id: 'demo-sco', category: 'sport', title: 'Match de football — Ligue 1',
      start: at(now, toSat, 20, 0), end: at(now, toSat, 22, 0),
      venue: 'Stade Raymond-Kopa', address: 'Boulevard Pierre de Coubertin', city: 'Angers', lat: 47.4606, lon: -0.5309,
      price: 'Tarif PMR sur demande', ticketUrl: '',
      pmr: { stage: 'oui', toilets: 'oui', companionFree: true },
      description: 'Espace PMR en tribune avec places accompagnant. Réservation conseillée auprès du club.',
      seedConfirmations: 0,
    },
    {
      id: 'demo-festival', category: 'festival', title: 'Festival Hiver Électrique',
      start: at(now, toSat, 18, 0), end: at(now, toSat + 1, 2, 0),
      venue: 'Parc des Expositions', address: 'Route de Paris', city: 'Angers', lat: 47.5047, lon: -0.4910,
      price: '29 €', ticketUrl: '',
      pmr: { stage: 'averifier', toilets: 'oui', companionFree: false },
      description: 'Trois scènes en intérieur. Sols en béton lisse annoncés par l\'organisateur.',
      seedConfirmations: 0,
    },
    {
      id: 'demo-expo', category: 'expo', title: 'Exposition « Lumières d\'Anjou »',
      start: at(now, 0, 10, 0), end: at(now, 30, 18, 0),
      venue: 'Musée des Beaux-Arts', address: '14 rue du Musée', city: 'Angers', lat: 47.4695, lon: -0.5508,
      price: '6 € — gratuit accompagnant', ticketUrl: '',
      pmr: { stage: 'oui', toilets: 'oui', companionFree: true },
      description: 'Parcours de plain-pied avec ascenseur entre les niveaux. Bancs dans chaque salle.',
      seedConfirmations: 3,
    },
    {
      id: 'demo-bar', category: 'soiree', title: 'Bar concert — Folk & Blues',
      start: at(now, toSat, 21, 30), end: at(now, toSat, 23, 59),
      venue: 'Bar du Ralliement (fictif)', address: 'Centre-ville', city: 'Angers', lat: 47.4716, lon: -0.5520,
      price: 'Entrée libre', ticketUrl: '',
      pmr: { stage: 'non', toilets: 'non', companionFree: true },
      description: 'Petite salle en rez-de-chaussée, mais une marche à l\'entrée et toilettes à l\'étage.',
      seedConfirmations: 1,
    },
    {
      id: 'demo-quai', category: 'spectacle', title: 'Théâtre — Création contemporaine',
      start: at(now, 5, 20, 0), end: at(now, 5, 22, 0),
      venue: 'Le Quai', address: 'Cale de la Savatte', city: 'Angers', lat: 47.4745, lon: -0.5578,
      price: '18 €', ticketUrl: '',
      pmr: { stage: 'oui', toilets: 'averifier', companionFree: false },
      description: 'Places PMR en bas de gradin. Signaler votre venue à la billetterie.',
      seedConfirmations: 0,
    },
  ].map((e) => ({ ...e, source: 'demo', trustBase: 'organisateur' }));
}

const WALKS = [
  {
    id: 'walk-maine', title: 'Bords de Maine — promenade Jean-Turc',
    city: 'Angers', lat: 47.4762, lon: -0.5590, emoji: '🌊', g: ['#0077b6', '#00b4d8'],
    distance: 3.2, slope: 3, surface: 'enrobé lisse', level: 'manuel', benches: true, wc: true,
    parking: { label: 'Places PMR quai Ligny (à vérifier)', lat: 47.4752, lon: -0.5582 },
    route: [[47.4762, -0.5590], [47.4740, -0.5570], [47.4712, -0.5560], [47.4688, -0.5562], [47.4668, -0.5572]],
    description: 'Promenade le long de la Maine, larges allées en enrobé, vue sur le château. Quelques bordures abaissées à repérer aux traversées.',
  },
  {
    id: 'walk-lac', title: 'Tour du Lac de Maine',
    city: 'Angers', lat: 47.4625, lon: -0.5925, emoji: '🦆', g: ['#2b9348', '#0077b6'],
    distance: 4.8, slope: 2, surface: 'mixte enrobé / stabilisé', level: 'assist', benches: true, wc: true,
    parking: { label: 'Parking base nautique — places PMR (à vérifier)', lat: 47.4630, lon: -0.5905 },
    route: [[47.4625, -0.5925], [47.4600, -0.5990], [47.4560, -0.6010], [47.4530, -0.5960], [47.4545, -0.5890], [47.4590, -0.5880], [47.4625, -0.5925]],
    description: 'Boucle plate autour du lac. Portions en stabilisé compact : une 3e roue rend le tour plus confortable.',
  },
  {
    id: 'walk-balzac', title: 'Parc de Balzac — prairies et étangs',
    city: 'Angers', lat: 47.4602, lon: -0.5715, emoji: '🌾', g: ['#606c38', '#bc6c25'],
    distance: 2.6, slope: 5, surface: 'stabilisé / terre', level: 'elec', benches: true, wc: false,
    parking: { label: 'Entrée boulevard Jean-Moulin (à vérifier)', lat: 47.4612, lon: -0.5700 },
    route: [[47.4602, -0.5715], [47.4585, -0.5750], [47.4560, -0.5770], [47.4545, -0.5735], [47.4570, -0.5700], [47.4602, -0.5715]],
    description: 'Grand parc naturel. Chemins en terre pouvant être boueux après la pluie : fauteuil électrique ou tout-terrain conseillé.',
  },
].map((w) => ({ ...w, source: 'demo', trustBase: 'organisateur' }));

/* ---------------------------------------------------------------------
   5. STOCKAGE — localStorage par défaut, Supabase si configuré
   --------------------------------------------------------------------- */
function miniSupabase(url, key) {
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  class Query {
    constructor(table) { this.t = table; this.p = new URLSearchParams(); this.method = 'GET'; this.body = null; this.ret = false; this.one = false; }
    select(cols = '*') { this.p.set('select', cols); if (this.method === 'POST') this.ret = true; return this; }
    order(col, { ascending = true } = {}) { this.p.set('order', `${col}.${ascending ? 'asc' : 'desc'}`); return this; }
    limit(n) { this.p.set('limit', String(n)); return this; }
    eq(col, v) { this.p.append(col, `eq.${v}`); return this; }
    gt(col, v) { this.p.append(col, `gt.${v}`); return this; }
    gte(col, v) { this.p.append(col, `gte.${v}`); return this; }
    insert(row) { this.method = 'POST'; this.body = JSON.stringify(row); return this; }
    single() { this.one = true; return this; }
    async run() {
      const headers = { ...H };
      if (this.method === 'POST') headers.Prefer = this.ret ? 'return=representation' : 'return=minimal';
      if (this.one) headers.Accept = 'application/vnd.pgrst.object+json';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(`${url}/rest/v1/${this.t}?${this.p}`, { method: this.method, headers, body: this.body, signal: ctrl.signal });
        const txt = await res.text();
        let j = null; try { j = txt ? JSON.parse(txt) : null; } catch { /* réponse non JSON */ }
        if (!res.ok) return { data: null, error: { code: j?.code || String(res.status), message: j?.message || res.statusText, status: res.status } };
        return { data: j, error: null };
      } catch (e) {
        return { data: null, error: { code: 'network', message: String(e) } };
      } finally { clearTimeout(timer); }
    }
    then(ok, ko) { return this.run().then(ok, ko); }
  }
  return { from: (table) => new Query(table) };
}

const Store = {
  backend: 'local',
  sb: null,

  // Client REST maison (PostgREST) : remplace supabase-js chargé depuis esm.sh
  // (≈ 1,5 s et une dizaine de modules en moins au démarrage, plus de dépendance à un CDN tiers).
  async init() {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;
    if (new URLSearchParams(location.search).has('local')) return; // ?local : mode hors Supabase (tests, démonstration)
    this.sb = miniSupabase(SUPABASE_URL, SUPABASE_ANON_KEY);
    this.backend = 'supabase';
  },

  // Fiches ajoutées par la communauté : kind = 'event' | 'walk'
  async listItems() {
    if (this.backend === 'supabase') {
      const { data, error } = await this.sb.from('rs_items')
        .select('*')
        .order('created_at', { ascending: false }).limit(500);
      if (!error) return data.map(fromRow);
      console.warn('[Supabase] lecture', error);
    }
    return ls.get('rs:items', []);
  },

  async addItem(kind, data) {
    if (this.backend === 'supabase') {
      const { data: row, error } = await this.sb.from('rs_items').insert({ kind, city: data.city, data, ...eventColumns(kind, data) }).select('id').single();
      if (error) throw error;
      return `sb-${row.id}`;
    }
    const items = ls.get('rs:items', []);
    const id = `user-${uuid()}`;
    items.unshift({ ...data, id, kind, source: 'user' });
    ls.set('rs:items', items);
    return id;
  },

  // Confirmations « testé sur place » : nombre + date de la dernière (score de fraîcheur).
  // Supabase : vue rs_item_stats (item_id, confirmations_count, last_verified_at) ; repli sur la table brute.
  last: {}, // item_id → date ISO de la dernière confirmation
  async confirmations() {
    if (this.backend === 'supabase') {
      const v = await this.sb.from('rs_item_stats').select('*').limit(10000);
      if (!v.error) {
        this.last = Object.fromEntries(v.data.map((r) => [r.item_id, r.last_verified_at]));
        this.recent = Object.fromEntries(v.data.map((r) => [r.item_id, r.recent_90j ?? null]));
        return Object.fromEntries(v.data.map((r) => [r.item_id, r.confirmations_count]));
      }
      const { data, error } = await this.sb.from('rs_confirmations').select('item_id, created_at').limit(10000);
      if (!error) {
        const n = {}, last = {};
        for (const r of data) {
          n[r.item_id] = (n[r.item_id] || 0) + 1;
          if (!last[r.item_id] || r.created_at > last[r.item_id]) last[r.item_id] = r.created_at;
        }
        this.last = last;
        return n;
      }
    }
    this.last = ls.get('rs:confirmDates', {});
    return ls.get('rs:confirmations', {});
  },

  hasVoted(id) { return ls.get('rs:myVotes', []).includes(id); },

  // Obstacles temporaires (arbre tombé, travaux, boue…) : visibles 7 jours puis effacés automatiquement.
  // Supabase : table rs_obstacles (voir supabase.sql) — expiration fixée côté serveur, non modifiable par le client.
  async obstacles() {
    if (this.backend === 'supabase') {
      const { data, error } = await this.sb.from('rs_obstacles').select('id,item_id,type,note,lat,lon,created_at,expires_at')
        .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1000);
      if (!error) return data;
      console.warn('[Supabase] obstacles', error);
    }
    const now = Date.now();
    const list = ls.get('rs:obstacles', []).filter((o) => new Date(o.expires_at).getTime() > now);
    ls.set('rs:obstacles', list);
    return list;
  },

  async reportObstacle(o) {
    if (this.backend === 'supabase') {
      const { error } = await this.sb.from('rs_obstacles').insert({ ...o, device_id: DEVICE_ID });
      if (error) throw error;
      return;
    }
    const list = ls.get('rs:obstacles', []);
    list.unshift({ ...o, id: uuid(), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + OBSTACLE_DAYS * 864e5).toISOString() });
    ls.set('rs:obstacles', list.slice(0, 300));
  },

  async confirm(id) {
    if (this.hasVoted(id)) return false;
    if (this.backend === 'supabase') {
      const { error } = await this.sb.from('rs_confirmations').insert({ item_id: id, device_id: DEVICE_ID });
      if (error && error.code !== '23505') throw error; // 23505 = déjà voté (contrainte unique)
    } else {
      const c = ls.get('rs:confirmations', {});
      c[id] = (c[id] || 0) + 1;
      ls.set('rs:confirmations', c);
      ls.set('rs:confirmDates', { ...ls.get('rs:confirmDates', {}), [id]: new Date().toISOString() });
    }
    ls.set('rs:myVotes', [...ls.get('rs:myVotes', []), id]);
    return true;
  },

  // Avis terrain « J'ai testé sur place » (table rs_avis ; repli localStorage « rs:avis »)
  recent: {},
  avisDoneToday(id) { return ls.get('rs:avisDone', {})[id] === new Date().toISOString().slice(0, 10); },
  async addAvis(id, a) {
    const row = { item_id: id, device_id: DEVICE_ID, ...a };
    if (this.backend === 'supabase') {
      const { error } = await this.sb.from('rs_avis').insert(row);
      if (error && error.code !== '23505') throw error; // 23505 : déjà un avis aujourd'hui depuis cet appareil
    } else {
      const all = ls.get('rs:avis', []);
      all.unshift({ ...row, created_at: new Date().toISOString() });
      ls.set('rs:avis', all.slice(0, 500));
      if (a.entree === true) { // seul un « oui » à l'entrée confirme l'accessibilité
        const c = ls.get('rs:confirmations', {}); c[id] = (c[id] || 0) + 1; ls.set('rs:confirmations', c);
        ls.set('rs:confirmDates', { ...ls.get('rs:confirmDates', {}), [id]: new Date().toISOString() });
      }
    }
    ls.set('rs:avisDone', { ...ls.get('rs:avisDone', {}), [id]: new Date().toISOString().slice(0, 10) });
  },
  async avis() {
    if (this.backend === 'supabase') {
      const since = new Date(Date.now() - 730 * 864e5).toISOString(); // 2 ans d'avis
      const { data, error } = await this.sb.from('rs_avis')
        .select('item_id, entree, wc_sans_aide, circulation, terrasse_sans_ressaut, porte_wc_cm, sous_table_cm, commentaire, menu, ambiance, table_pmr, created_at')
        .gte('created_at', since).order('created_at', { ascending: false }).limit(5000);
      if (!error) return data;
    }
    return ls.get('rs:avis', []);
  },
};

/* Détails pratiques du quotidien */
const MENU_TYPES = { qr: '📱 QR code', papier: '📄 Carte papier', 'grands-caracteres': '🔠 Grands caractères', braille: '⠿ Braille' };
const AMBIANCES = { calme: '🤫 Calme', modere: '🙂 Modéré', anime: '🎉 Animé' };
const OSM_RESERVATION = { yes: 'possible', required: 'obligatoire', recommended: 'conseillée', no: 'non' };

/* Résumé des avis par fiche : majorité oui/non par question, dernière mesure, 3 derniers commentaires */
const AVIS_Q = ['entree', 'wc_sans_aide', 'circulation', 'terrasse_sans_ressaut'];
function summarizeAvis(rows) {
  const by = {};
  for (const r of rows) { // du plus récent au plus ancien
    const s = by[r.item_id] ||= { count: 0, yes: {}, no: {}, comments: [], last: null, porteWcCm: null, sousTableCm: null, menu: {}, amb: {} };
    s.count++;
    s.last ||= r.created_at;
    for (const q of AVIS_Q) {
      if (r[q] === true) s.yes[q] = (s.yes[q] || 0) + 1;
      if (r[q] === false) s.no[q] = (s.no[q] || 0) + 1;
    }
    s.porteWcCm ??= r.porte_wc_cm ?? null;
    s.sousTableCm ??= r.sous_table_cm ?? null;
    (r.menu || []).forEach((m) => { if (MENU_TYPES[m]) s.menu[m] = (s.menu[m] || 0) + 1; });
    if (AMBIANCES[r.ambiance]) s.amb[r.ambiance] = (s.amb[r.ambiance] || 0) + 1;
    if (r.table_pmr === true) s.yes.table_pmr = (s.yes.table_pmr || 0) + 1;
    if (r.table_pmr === false) s.no.table_pmr = (s.no.table_pmr || 0) + 1;
    if (r.commentaire && s.comments.length < 3) s.comments.push({ t: r.commentaire, at: r.created_at });
  }
  const major = (s, q) => ((s.yes[q] || 0) > (s.no[q] || 0) ? true : (s.no[q] || 0) > (s.yes[q] || 0) ? false : null);
  for (const s of Object.values(by)) {
    Object.assign(s, {
      entreeOk: major(s, 'entree'), wcSansAide: major(s, 'wc_sans_aide'),
      circulation: major(s, 'circulation'), terrasseSansRessaut: major(s, 'terrasse_sans_ressaut'),
      tablePmr: major(s, 'table_pmr'),
      ambiance: Object.entries(s.amb).sort((a, b) => b[1] - a[1])[0]?.[0] || null, // la plus citée
      menus: Object.keys(MENU_TYPES).filter((m) => s.menu[m]),
    });
  }
  return by;
}
async function loadAvis() {
  try { state.avisSummary = summarizeAvis(await Store.avis()); } catch { /* hors ligne */ }
}

/* Favoris : on garde un instantané de la fiche pour la retrouver même hors de la ville courante */
const Favs = {
  all() { return ls.get('rs:favs', {}); },
  has(id) { return Boolean(this.all()[id]); },
  toggle(item) {
    const f = this.all();
    if (f[item.id]) delete f[item.id];
    else f[item.id] = { ...item, start: item.start?.toISOString?.() ?? item.start, end: item.end?.toISOString?.() ?? item.end };
    ls.set('rs:favs', f);
    return Boolean(f[item.id]);
  },
};

/* Listes thématiques (« Spots sympas entre amis », « Déjeuner rapide »…) : localStorage « rs:lists ».
   Chaque lieu est gardé en instantané (comme les favoris) pour rester consultable hors de la ville courante.
   ⭐ Favoris reste la liste par défaut (rs:favs), inchangée. */
const LIST_SUGGESTIONS = [
  { name: 'Spots sympas entre amis', emoji: '🎉' },
  { name: 'Déjeuner rapide', emoji: '⚡' },
  { name: 'À tester', emoji: '🧪' },
];
const snapshotOf = (item) => ({ ...item, kind: kindOf(item), start: item.start?.toISOString?.() ?? item.start, end: item.end?.toISOString?.() ?? item.end });
const Lists = {
  data() { const d = ls.get('rs:lists', null); return d?.v === 1 && Array.isArray(d.lists) ? d : { v: 1, lists: [] }; },
  save(d) { ls.set('rs:lists', d); },
  all() { return this.data().lists; },
  get(id) { return this.all().find((l) => l.id === id); },
  create(name, emoji = '📋') {
    const d = this.data();
    const clean = String(name).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!clean) return null;
    const dup = d.lists.find((l) => norm(l.name) === norm(clean));
    if (dup) return dup;
    const l = { id: `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: clean, emoji, items: [] };
    d.lists.push(l); this.save(d);
    return l;
  },
  rename(id, name) { const d = this.data(), l = d.lists.find((x) => x.id === id); const n = String(name || '').trim().slice(0, 40); if (l && n) { l.name = n; this.save(d); } },
  remove(id) { const d = this.data(); d.lists = d.lists.filter((l) => l.id !== id); this.save(d); },
  has(listId, itemId) { return Boolean(this.get(listId)?.items.some((i) => i.id === itemId)); },
  toggle(listId, item) {
    const d = this.data(), l = d.lists.find((x) => x.id === listId);
    if (!l) return false;
    const i = l.items.findIndex((x) => x.id === item.id);
    if (i >= 0) l.items.splice(i, 1); else l.items.push(snapshotOf(item));
    this.save(d);
    return i < 0;
  },
  removeItem(listId, itemId) { const d = this.data(), l = d.lists.find((x) => x.id === listId); if (l) { l.items = l.items.filter((x) => x.id !== itemId); this.save(d); } },
  find(itemId) { for (const l of this.all()) { const it = l.items.find((x) => x.id === itemId); if (it) return it; } return undefined; },
  listsOf(itemId) { return this.all().filter((l) => l.items.some((x) => x.id === itemId)); },
};

/* ---------------------------------------------------------------------
   6. OPENAGENDA
   Doc : https://developers.openagenda.com/en/evenements/lecture
   --------------------------------------------------------------------- */
const tr = (v) => (v == null ? '' : typeof v === 'string' ? v : v.fr ?? Object.values(v)[0] ?? '');

function guessCategory(text) {
  const t = norm(text);
  if (/concert|live|musique|dj|jazz|rock|rap/.test(t)) return 'concert';
  if (/festival/.test(t)) return 'festival';
  if (/expo|musee|galerie/.test(t)) return 'expo';
  if (/match|sport|course|tournoi|basket|foot|rugby|hand/.test(t)) return 'sport';
  if (/theatre|spectacle|danse|cirque|humour/.test(t)) return 'spectacle';
  if (/soiree|bal|club|fete/.test(t)) return 'soiree';
  return 'autre';
}

// ---- Styles musicaux (repris de Sono) ----
const MUSIC_STYLES = [
  { id: 'rock', label: 'Rock / Indie' }, { id: 'electro', label: 'Électro / Techno' }, { id: 'rap', label: 'Rap / Hip-Hop' },
  { id: 'pop', label: 'Pop / Variété' }, { id: 'jazz', label: 'Jazz / Blues' }, { id: 'classique', label: 'Classique' },
  { id: 'reggae', label: 'Reggae / Dub' }, { id: 'metal', label: 'Métal' },
];
// Ordre important : le premier style qui correspond l'emporte
const STYLE_RES = [
  ['metal', /metal|métal|hardcore|punk/],
  ['jazz', /jazz|blues|soul|swing|gospel/],
  ['classique', /classi|orchestre|symphon|opéra|opera|baroque|quatuor|philharmon|récital|recital|conservatoire|auditorium/],
  ['rap', /\brap\b|hip.?hop|r&b|\brnb\b/],
  ['reggae', /reggae|\bdub\b|\bska\b/],
  ['electro', /techno|électro|electro|house|\bdj\b|clubbing|club night|\bedm\b/],
  ['rock', /rock|indie|folk|alternative|grunge/],
  ['pop', /\bpop\b|variét|chanson|karaok/],
];
const matchStyle = (text = '') => { const t = text.toLowerCase(); return (STYLE_RES.find(([, re]) => re.test(t)) || [])[0] || null; };
const guessStyle = (text = '') => matchStyle(text) || 'pop';
const styleLabel = (id) => (MUSIC_STYLES.find((s) => s.id === id) || {}).label || '';

const MUSIC_RE = /concert|\blive\b|jazz|blues|\brock\b|\brap\b|hip.?hop|\bdj\b|techno|électro|electro|musique|musical|orchestre|symphon|opéra|opera|chorale|chœur|choeur|récital|recital|reggae|\bdub\b|metal|métal|chanson|fanfare|quatuor|scène ouverte|philharmon/i;
const isMusic = (title, keywords, desc) => MUSIC_RE.test(`${title} ${keywords}`) || /\bconcerts?\b/i.test(desc);

// ---- Index « ville → agendas OpenAgenda qui y publient de la musique » (415 agendas, 464 villes, généré le 4/12/2026) ----
const OA_INDEX_URL = 'data/oa-index.json';
let oaIndexPromise;
const indexKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s+\d.*$/, '').replace(/['’]/g, ' ').replace(/[^a-z0-9 -]/g, '').trim();
function loadOaIndex() {
  oaIndexPromise ??= fetch(OA_INDEX_URL).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return oaIndexPromise;
}
// Agendas propres à la ville : index + agendas dont le nom évoque la ville (hors agendas fixes)
async function cityAgendas(city) {
  const [index, found] = await Promise.all([
    loadOaIndex(),
    fetch(`https://api.openagenda.com/v2/agendas?key=${OPENAGENDA_API_KEY}&search=${encodeURIComponent(city)}&size=15`).then((r) => r.json()).catch(() => ({})),
  ]);
  return [...new Set([...(index[indexKey(city)] || []).map(String), ...(found.agendas || []).map((a) => String(a.uid))])]
    .filter((u) => !OPENAGENDA_AGENDA_UIDS.includes(u));
}

function mapOpenAgenda(e, declared = false, agendaUid = OPENAGENDA_AGENDA_UID) {
  const loc = e.location || {};
  const now = Date.now();
  const timings = (e.timings || []).map((t) => ({ begin: new Date(t.begin), end: new Date(t.end) }));
  const next = timings.find((t) => t.end.getTime() > now) || timings[0] || { begin: new Date(e.firstTiming?.begin || now), end: new Date(e.lastTiming?.end || now) };
  const title = tr(e.title);
  const conditions = tr(e.conditions);
  const reg = (e.registration || []).find((r) => r.type === 'link');
  const img = e.image ? `${e.image.base || ''}${e.image.filename || ''}` : '';
  const text = `${title} ${tr(e.keywords)} ${tr(e.description)}`;
  const category = guessCategory(text);
  const music = isMusic(title, tr(e.keywords), tr(e.description));
  return {
    id: `oa-${e.uid}`,
    source: 'openagenda',
    category: music && category === 'autre' ? 'concert' : category,
    style: music || category === 'concert' ? guessStyle(text) : null,
    cancelled: e.status === 6 || /^\s*annul/i.test(title),
    title,
    start: next.begin, end: next.end,
    venue: loc.name || '', address: loc.address || '', city: loc.city || '',
    lat: loc.latitude, lon: loc.longitude,
    image: safeUrl(img),
    price: conditions,
    ticketUrl: reg ? safeUrl(reg.value) : '',
    description: tr(e.description),
    // OpenAgenda ne déclare que « accessible moteur » : les critères détaillés restent à vérifier.
    pmr: { stage: 'averifier', toilets: 'averifier', companionFree: /accompagn\w*\s+(gratuit|offert)/i.test(conditions) ? true : null },
    trustBase: 'organisateur',
    declaredMI: declared,
    seedConfirmations: 0,
    url: e.slug ? `https://openagenda.com/agendas/${agendaUid}/events/${e.slug}` : '',
  };
}

async function oaQuery(agendaUid, city, onlyMI) {
  const url = new URL(`https://api.openagenda.com/v2/agendas/${encodeURIComponent(agendaUid)}/events`);
  url.searchParams.set('key', OPENAGENDA_API_KEY);
  url.searchParams.append('relative[]', 'current');
  url.searchParams.append('relative[]', 'upcoming');
  if (onlyMI) url.searchParams.append('accessibility[]', 'mi'); // mi = handicap moteur
  url.searchParams.append('city[]', city);
  url.searchParams.set('monolingual', 'fr');
  url.searchParams.set('detailed', '1');
  url.searchParams.set('size', '100');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OpenAgenda HTTP ${res.status}`);
  return (await res.json()).events || [];
}

async function fetchOpenAgenda(city) {
  // 1 requête filtrée « mi » pour savoir quels événements sont DÉCLARÉS accessibles,
  // 1 requête complète (sauf si OPENAGENDA_ONLY_DECLARED) pour le reste.
  // Un agenda en erreur n'empêche pas les autres de s'afficher.
  const results = await Promise.allSettled(OPENAGENDA_AGENDA_UIDS.map(async (uid) => {
    const [mi, all] = await Promise.all([
      oaQuery(uid, city, true),
      OPENAGENDA_ONLY_DECLARED ? Promise.resolve([]) : oaQuery(uid, city, false),
    ]);
    return { uid, mi, all };
  }));
  // Agendas de la ville (index national + recherche) : une seule requête chacun ;
  // on n'en garde que les vraies sorties (concerts, festivals, expos, spectacles, sport, soirées).
  const extras = await cityAgendas(city).catch(() => []);
  const extraRes = await Promise.allSettled(extras.map(async (uid) => ({ uid, all: await oaQuery(uid, city, false) })));

  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const okExtra = extraRes.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length && !okExtra.length) throw new Error('Aucun agenda OpenAgenda joignable');
  const byId = new Map();
  for (const { uid, mi, all } of ok) {
    const miIds = new Set(mi.map((e) => e.uid));
    for (const e of [...mi, ...all]) if (!byId.has(e.uid)) byId.set(e.uid, mapOpenAgenda(e, miIds.has(e.uid), uid));
  }
  for (const { uid, all } of okExtra) {
    for (const e of all) {
      if (byId.has(e.uid)) continue;
      const ev = mapOpenAgenda(e, e.accessibility?.mi === true, uid);
      if (ev.category !== 'autre') byId.set(e.uid, ev);
    }
  }
  return [...byId.values()].filter((ev) => !ev.cancelled && !isNaN(ev.start));
}

/* ---------------------------------------------------------------------
   7. ÉTAT
   --------------------------------------------------------------------- */
const state = {
  city: ls.get('rs:city', DEFAULT_CITY),
  styles: new Set(), // styles musicaux choisis (vide = tous)
  events: [],
  userItems: [],
  confirmations: {},
  filters: new Set(),
  equip: ls.get('rs:equip', 'all'), // « Mon équipement » : filtre des balades + profil transmis à GPS PMR
  obstacles: [],
  trails: [], trailsStatus: 'idle', trailsRadius: ls.get('rs:trailsRadius', 10),
  walkFavOnly: false,
  view: 'list',
  mode: 'demo', // 'demo' | 'openagenda' | 'error'
  sub: 'agenda', // 'agenda' | 'places' (onglet Sorties)
  places: [],
  placesStatus: 'idle', // 'idle' | 'loading' | 'ok' | 'error'
  pcat: 'all',
  pAccess: false,
  pDay: (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })(), // jour choisi dans « Bars & salles »
  pNight: false, // n'afficher que les lieux qui ont une soirée musicale ce jour-là
  pStyles: null, // = state.styles (même Set) : un seul choix de styles pour Agenda et Bars & salles
  pVerified: false,
  // Filtres unifiés de l'onglet Sorties (voir applySortiesFilters)
  sf: { when: 'all', date: null, access: false, verified: false, companion: false, fav: false },
  pFav: false,
  pView: 'list',
  placesMap: null,
  // Restaurants
  restos: [], restosStatus: 'idle', restosFull: 'idle', feedStatus: 'idle', restosSrc: {}, restosErr: '',
  rType: 'all', rLevel: 'all', rAccess: 'all', alDate: null, avisSummary: {}, rFlags: new Set(), rCuisine: 'all', rQuery: '', rSort: 'access',
  rRadius: ls.get('rs:rRadius', 2), rCenter: null, rOrigin: null, rView: 'list', restosMap: null,
  map: null,
  miniMap: null,
};

state.pStyles = state.styles;

const isDemoMode = () => !OPENAGENDA_API_KEY || !OPENAGENDA_AGENDA_UID;

function confirmCount(item) {
  // fiches Supabase : colonne confirmations_count en secours si la vue de stats n'est pas lisible
  return (item.seedConfirmations || 0) + Math.max(state.confirmations[item.id] || 0, item.confirmationsCount || 0);
}

/* ---- Score de fraîcheur : « 🏅 Vérifié il y a 2 mois · 3 confirmations » ---- */
function lastVerifiedOf(item) {
  const d = Store.last[item.id] || item.lastVerifiedAt;
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(+t) ? t : null;
}
function agoText(d) {
  const days = Math.floor((Date.now() - d) / 864e5);
  if (days < 1) return 'aujourd\'hui';
  if (days < 2) return 'hier';
  if (days < 31) return `il y a ${days} jours`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `il y a ${months} mois`;
  const years = Math.floor(months / 12);
  return `il y a ${years} an${years > 1 ? 's' : ''}`;
}
// fresh ≤ 6 mois · aging ≤ 18 mois (à revérifier) · stale au-delà
function freshness(item) {
  const n = confirmCount(item), last = lastVerifiedOf(item);
  const months = last ? (Date.now() - last) / (30.44 * 864e5) : null;
  const level = months == null ? (n ? 'fresh' : 'none') : months <= 6 ? 'fresh' : months <= 18 ? 'aging' : 'stale';
  return { n, last, level };
}
function freshnessBadge(item) {
  const { n, last, level } = freshness(item);
  if (!n) return '';
  const cls = { fresh: 'trust-community', aging: 'warn', stale: 'no' }[level];
  const txt = `${last ? `Vérifié ${agoText(last)}` : 'Testé en fauteuil'} · ${n} confirmation${n > 1 ? 's' : ''}${level === 'stale' ? ' · à revérifier' : ''}`;
  return `<span class="badge ${cls}"${last ? ` title="Dernière confirmation : ${esc(last.toLocaleDateString('fr-FR'))}"` : ''}><span aria-hidden="true">🏅</span> ${esc(txt)}</span>`;
}
function trustOf(item) { return confirmCount(item) >= CONFIRMATIONS_FOR_COMMUNITY_BADGE ? 'communaute' : 'organisateur'; }

function allWalks() {
  const user = state.userItems.filter((i) => i.kind === 'walk');
  return [...user, ...state.trails];
}
// Type d'une fiche : 'event' | 'walk' | 'place' | 'resto'
function kindOf(item) {
  if (item.kind) return item.kind;
  if (item.source === 'osm' || String(item.id).startsWith('osm-')) return 'place';
  if (item.distance !== undefined || String(item.id).startsWith('walk-')) return 'walk';
  return 'event';
}
function findItem(id) {
  return state.events.find((e) => e.id === id)
    || state.places.find((p) => p.id === id)
    || state.restos.find((r) => r.id === id)
    || allWalks().find((w) => w.id === id)
    || state.userItems.find((i) => i.id === id)
    || reviveFav(Favs.all()[id])
    || reviveFav(Lists.find(id))
    || sharedItems.get(id); // lieu reçu dans une liste partagée (fiche allégée)
}
function reviveFav(f) { return f ? { ...f, start: f.start ? new Date(f.start) : undefined, end: f.end ? new Date(f.end) : undefined } : undefined; }

/* ---------------------------------------------------------------------
   8. RENDU — badges
   --------------------------------------------------------------------- */
const TRI = {
  oui: { cls: 'ok', txt: 'Oui', ico: '✅' },
  non: { cls: 'no', txt: 'Non', ico: '❌' },
  averifier: { cls: 'warn', txt: 'À vérifier', ico: '❓' },
};
function triBadge(v) { const t = TRI[v] || TRI.averifier; return `<span class="badge ${t.cls}"><span aria-hidden="true">${t.ico}</span> ${t.txt}</span>`; }

function trustBadge(item, { inSheet = false } = {}) {
  if (trustOf(item) === 'communaute') return freshnessBadge(item);
  // Rien de déclaré (événement OpenAgenda sans critère, lieu OSM) : pas de badge « organisateur » trompeur
  if (item.source === 'geotrek') return `<span class="badge trust-community"><span aria-hidden="true">🏛</span> Vérifié par ${esc(item.producer)}</span>`;
  if (item.source === 'osm-trail') return `<span class="badge info"><span aria-hidden="true">🤖</span> Évaluation auto (OpenStreetMap)</span>`;
  if ((item.source === 'openagenda' && !item.declaredMI) || item.source === 'osm') {
    return inSheet ? `<span class="badge warn"><span aria-hidden="true">❓</span> Pas encore vérifié</span>` : '';
  }
  return `<span class="badge info"><span aria-hidden="true">📝</span> Déclaré par l'organisateur</span>`;
}
const li = (html) => (html ? `<li>${html}</li>` : '');

// Pour OpenAgenda : l'organisateur a-t-il coché « accessible handicap moteur » ?
function miBadge(e) {
  if (e.source !== 'openagenda') return '';
  return e.declaredMI
    ? `<li><span class="badge ok"><span aria-hidden="true">♿</span> Accès fauteuil déclaré</span></li>`
    : `<li><span class="badge warn"><span aria-hidden="true">♿</span> Accessibilité non déclarée</span></li>`;
}

function companionBadge(v) {
  if (v === true) return `<span class="badge ok"><span aria-hidden="true">🤝</span> Accompagnant gratuit</span>`;
  if (v === false) return `<span class="badge no"><span aria-hidden="true">🤝</span> Accompagnant payant</span>`;
  return `<span class="badge warn"><span aria-hidden="true">🤝</span> Accompagnant : à vérifier</span>`;
}

function media(item, cls) {
  const c = CATS[item.category] || {};
  const g = item.g || c.g || CATS.autre.g;
  const emoji = item.emoji || c.emoji || '✨';
  const img = item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<div class="${cls}" style="--g1:${esc(g[0])};--g2:${esc(g[1])}"><span aria-hidden="true">${emoji}</span>${img}`;
}

/* ---------------------------------------------------------------------
   9. ONGLET SORTIES
   --------------------------------------------------------------------- */
function filteredEvents() {
  const now = new Date();
  const [wkStart, wkEnd] = weekendRange(now);
  let list = state.filters.has('favorites')
    ? Object.values(Favs.all()).filter((f) => kindOf(f) === 'event').map(reviveFav)
    : state.events;

  list = list.filter((e) => !e.end || e.end >= now);
  for (const f of state.filters) {
    if (f === 'tonight') list = list.filter((e) => sameDay(e.start, now) && e.start.getHours() >= 17);
    if (f === 'weekend') list = list.filter((e) => e.start <= wkEnd && (e.end || e.start) >= wkStart);
    if (f === 'day') { const d0 = +state.pDay, d1 = d0 + 864e5; list = list.filter((e) => +e.start < d1 && +(e.end || e.start) >= d0); }
    if (f === 'companion') list = list.filter((e) => e.pmr?.companionFree === true);
    if (f === 'verified') list = list.filter((e) => trustOf(e) === 'communaute');
    if (f === 'venue') list = list.filter(eventAccessible);
  }
  if (state.styles.size) list = list.filter((e) => state.styles.has(e.style));
  return list.sort((a, b) => a.start - b.start);
}

function eventCard(e) {
  const c = CATS[e.category] || CATS.autre;
  const sameDayEvt = e.end && sameDay(e.start, e.end);
  const when = e.start < new Date() && e.end > new Date() && !sameDayEvt ? 'En cours' : fmtDay.format(e.start);
  return `
  <a class="card" href="#event/${encodeURIComponent(e.id)}">
    ${media(e, 'card-media')}
      <span class="card-date">${esc(when)}</span>
      ${e.source === 'demo' ? '<span class="card-tag">Démo</span>' : e.source === 'user' ? '<span class="card-tag">Communauté</span>' : ''}
      ${Favs.has(e.id) ? '<span class="card-fav" aria-label="Dans vos favoris">⭐</span>' : ''}
    </div>
    <div class="card-body">
      <p class="card-cat">${c.emoji} ${esc(c.label)}${e.style ? ` · ${esc((MUSIC_STYLES.find((s) => s.id === e.style) || {}).label || '')}` : ''}</p>
      <h2 class="card-title">${esc(e.title)}</h2>
      <p class="card-meta">📍 ${esc(e.venue || e.city)} · ${esc(fmtTime.format(e.start))}</p>
      <ul class="badges" aria-label="Accessibilité">
        ${li(trustBadge(e))}
        ${miBadge(e)}
        ${venueBadge(e)}
        <li><span class="badge ${TRI[e.pmr?.stage]?.cls || 'warn'}">👁 Scène : ${esc((TRI[e.pmr?.stage] || TRI.averifier).txt)}</span></li>
        <li><span class="badge ${TRI[e.pmr?.toilets]?.cls || 'warn'}">🚻 WC PMR : ${esc((TRI[e.pmr?.toilets] || TRI.averifier).txt)}</span></li>
        ${li(priceBadge(e))}
        ${e.pmr?.companionFree === true ? `<li>${companionBadge(true)}</li>` : ''}
      </ul>
    </div>
  </a>`;
}

function renderEvents() {
  const list = filteredEvents();
  setListHtml($('#events-list'), list.length
    ? list.map(eventCard).join('')
    : `<div class="empty"><b aria-hidden="true">🔍</b>Aucune sortie ne correspond.<br>Essayez d'enlever un filtre ou de proposer un événement dans l'onglet « Proposer ».</div>`);
  const pl = list.length > 1 ? 's' : '';
  $('#events-count').textContent = state.mode === 'openagenda' && !OPENAGENDA_ONLY_DECLARED
    ? `${list.length} sortie${pl} · ${list.filter((e) => eventAccessible(e) || e.source !== 'openagenda').length} avec accès fauteuil (déclaré, lieu accessible ou vérifié)`
    : `${list.length} sortie${pl} accessible${pl}`;
}

function renderBanner(extra = '') {
  const b = $('#source-banner');
  b.classList.toggle('warn', state.mode !== 'openagenda');
  b.classList.toggle('banner-plain', state.mode === 'openagenda');
  if (state.mode === 'openagenda') {
    // Information de fond repliée sur une ligne : la liste des sorties remonte d'autant sur mobile
    const open = b.querySelector('details')?.open ? ' open' : '';
    b.innerHTML = `<details class="banner-fold"${open}><summary><span aria-hidden="true">📡</span> D'où viennent ces sorties ?</summary><p>${OPENAGENDA_ONLY_DECLARED
      ? `Événements <strong>OpenAgenda</strong> déclarés accessibles (handicap moteur) + fiches de la communauté.${extra}`
      : `Événements <strong>OpenAgenda</strong> + fiches de la communauté. Les badges « ♿ » indiquent si l'organisateur a déclaré l'accès fauteuil : vérifiez puis confirmez sur place.${extra}`}</p></details>`;
  } else if (state.mode === 'error') {
    b.innerHTML = `<span aria-hidden="true">⚠️</span><span>OpenAgenda ne répond pas : affichage des données de démonstration.${extra}</span>`;
  } else {
    b.innerHTML = `<span aria-hidden="true">🧪</span><span><strong>Mode démo</strong> : événements et infos d'accessibilité fictifs (Angers). Ajoutez votre clé OpenAgenda en haut d'app.js pour des données réelles.${extra}</span>`;
  }
}

// Agenda = fiches de la communauté (ville choisie) + événements OpenAgenda
function composeEvents() {
  const user = state.userItems
    .filter((i) => i.kind === 'event' && norm(i.city) === norm(state.city))
    .map((i) => ({ ...i, start: new Date(i.start), end: i.end ? new Date(i.end) : new Date(new Date(i.start).getTime() + 3 * 3600e3) }));
  return [...user, ...(state.baseEvents || [])];
}

async function loadEvents() {
  const list = $('#events-list');
  list.setAttribute('aria-busy', 'true');
  list.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
  $('#city-label').textContent = state.city;

  let base = [];
  if (isDemoMode()) {
    state.mode = 'demo';
    base = norm(state.city) === norm('Angers') ? demoEvents() : [];
  } else {
    try {
      base = await fetchOpenAgenda(state.city);
      state.mode = 'openagenda';
    } catch (err) {
      console.error(err);
      state.mode = 'error';
      base = norm(state.city) === norm('Angers') ? demoEvents() : [];
    }
  }
  state.baseEvents = base;
  state.events = composeEvents();
  const note = isDemoMode() && norm(state.city) !== norm('Angers') ? ' Les données de démo ne couvrent qu\'Angers.' : '';
  renderBanner(note);
  list.setAttribute('aria-busy', 'false');
  renderEvents();
  if (state.places.length) renderPlaces(); // les styles des lieux dépendent de l'agenda
  // Croisement agenda × lieux : on charge les lieux de la ville en arrière-plan pour savoir où ont lieu les sorties
  else if (state.placesStatus === 'idle') loadPlaces().then(() => renderEvents()).catch(() => {});
}

async function setCity(city) {
  city = city.trim();
  if (!city) return;
  state.city = city.charAt(0).toUpperCase() + city.slice(1);
  ls.set('rs:city', state.city);
  state.places = []; state.placesStatus = 'idle';
  state.trails = []; state.trailsStatus = 'idle';
  state.restos = []; state.restosStatus = 'idle'; state.restosFull = 'idle'; state.rCenter = null; state.rUrgent = false; state.rAccuracy = null; urgentPrev = null; urgentLocating = false; $('#r-urgent') && setUrgentUi(false); $('#r-near')?.setAttribute('aria-pressed', 'false');
  if (!$('#panel-balades').hidden) loadTrails();
  if (!$('#panel-restos').hidden) loadRestos();
  if (state.sub === 'places') loadPlaces();
  await loadEvents();
  if (!$('#panel-sorties').hidden) $('#events-count').focus?.();
}

/* Autocomplétion des communes françaises (geo.api.gouv.fr) : debounce 300 ms, ↑ ↓ Entrée Échap */
function setupCityAutocomplete() {
  const input = $('#city-input'), box = $('#city-sugs');
  let items = [], active = -1, timer, ctrl;
  const close = () => { box.hidden = true; input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-activedescendant', ''); active = -1; };
  const mark = (i) => {
    active = i;
    [...box.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    input.setAttribute('aria-activedescendant', i >= 0 ? `city-sug-${i}` : '');
  };
  const choose = (c) => { if (!c) return; input.value = c.nom; close(); setCity(c.nom); };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) return close();
    timer = setTimeout(async () => {
      ctrl?.abort(); ctrl = new AbortController();
      const url = /^\d{5}$/.test(q)
        ? `https://geo.api.gouv.fr/communes?codePostal=${q}&fields=nom,codesPostaux,population&limit=6`
        : `https://geo.api.gouv.fr/communes?nom=${encodeURIComponent(q)}&fields=nom,codesPostaux,population&boost=population&limit=6`;
      try {
        items = await (await fetch(url, { signal: ctrl.signal })).json();
      } catch (err) { if (err.name === 'AbortError') return; items = []; }
      box.innerHTML = items.length
        ? items.map((c, i) => `<li id="city-sug-${i}" role="option" aria-selected="false" data-i="${i}"><strong>${esc(c.nom)}</strong><span>${esc((c.codesPostaux || [])[0] || '')}</span></li>`).join('')
        : '<li class="empty-sug">Aucune commune trouvée</li>';
      box.hidden = false; input.setAttribute('aria-expanded', 'true'); active = -1;
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (box.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); mark((active + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark((active - 1 + items.length) % items.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); } // ferme les suggestions sans effacer la saisie
  });
  box.addEventListener('mousedown', (e) => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); choose(items[+li.dataset.i]); } });
  input.addEventListener('blur', () => setTimeout(close, 150));
  $('#city-form').addEventListener('submit', close);
}

async function geolocateCity() {
  if (!('geolocation' in navigator)) return toast('Géolocalisation indisponible sur cet appareil');
  toast('Recherche de votre position…');
  navigator.geolocation.getCurrentPosition(async ({ coords }) => {
    try {
      let city = '';
      try { // Service officiel des communes françaises
        const [c] = await (await fetch(`https://geo.api.gouv.fr/communes?lat=${coords.latitude}&lon=${coords.longitude}&fields=nom&limit=1`)).json();
        city = c?.nom || '';
      } catch { /* hors France ou indisponible */ }
      if (!city) {
        const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=fr&lat=${coords.latitude}&lon=${coords.longitude}`)).json();
        const a = j.address || {};
        city = a.city || a.town || a.village || a.municipality || '';
      }
      if (city) { $('#city-input').value = city; await setCity(city); toast(`📍 ${city}`); }
      else toast('Ville introuvable pour cette position');
    } catch { toast('Impossible de trouver la ville'); }
  }, () => toast('Position refusée ou indisponible'), { enableHighAccuracy: false, timeout: 10000 });
}

/* ---------------------------------------------------------------------
   10. ONGLET BALADES
   --------------------------------------------------------------------- */
function filteredWalks() {
  let list = state.walkFavOnly ? Object.values(Favs.all()).filter((f) => kindOf(f) === 'walk') : allWalks();
  if (state.equip !== 'all') {
    const max = LEVELS[state.equip].rank;
    list = list.filter((w) => (LEVELS[w.level]?.rank || 9) <= max);
  }
  // Les plus accessibles d'abord, puis les plus proches
  return [...list].sort((a, b) => (LEVELS[a.level]?.rank || 9) - (LEVELS[b.level]?.rank || 9) || (a.near ?? 0) - (b.near ?? 0));
}

function walkCard(w) {
  const lvl = LEVELS[w.level] || LEVELS.elec;
  return `
  <a class="card" href="#walk/${encodeURIComponent(w.id)}">
    ${media({ ...w, emoji: w.emoji || '🌲', g: w.g || ['#2b9348', '#606c38'] }, 'card-media')}
      <span class="card-date">${esc(w.distance)} km</span>
      ${w.source === 'demo' ? '<span class="card-tag">Démo</span>' : w.source === 'user' ? '<span class="card-tag">Communauté</span>' : ''}
      ${Favs.has(w.id) ? '<span class="card-fav" aria-label="Dans vos favoris">⭐</span>' : ''}
    </div>
    <div class="card-body">
      <p class="card-cat">${w.source === 'osm-trail' || w.source === 'geotrek' ? `${w.emoji} ${esc(w.kindLabel)}` : '🌲 Balade'} · ${esc(w.city)}</p>
      <h2 class="card-title">${esc(w.title)}</h2>
      <p class="card-meta">${w.slope !== undefined && w.slope !== null && w.slope !== '' ? `Pente max ${esc(w.slope)} % · ` : ''}${esc(w.surface)}</p>
      ${miniProfileSvg(w.id)}
      ${w.network ? `<p class="card-meta">${esc(w.network)}</p>` : ''}
      <ul class="badges" aria-label="Accessibilité">
        <li><span class="badge ${levelCls(w.level)}">${esc(lvl.short)}</span></li>
        ${w.steps ? '<li><span class="badge no">🪜 Marches</span></li>' : ''}
        ${obstaclesFor(w.id).length ? `<li><span class="badge warn">⚠️ Obstacle signalé</span></li>` : ''}
        ${w.wc ? '<li><span class="badge ok">🚻 WC PMR</span></li>' : ''}
        ${w.benches ? '<li><span class="badge ok">🪑 Bancs</span></li>' : ''}
        <li>${trustBadge(w)}</li>
      </ul>
    </div>
  </a>`;
}

function renderWalks() {
  $('#trails-city').textContent = state.city;
  if (state.trailsStatus === 'loading' && !state.trails.length && !state.walkFavOnly) {
    $('#walks-list').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
    $('#walks-count').textContent = `Recherche des sentiers autour de ${state.city}… (OpenStreetMap peut mettre jusqu'à une minute)`;
    return;
  }
  const list = filteredWalks();
  const all = allWalks();
  const n = (l) => all.filter((w) => w.level === l).length;
  $('#walks-list').innerHTML = list.length
    ? list.map(walkCard).join('')
    : state.trailsStatus === 'error' && !all.length
      ? `<div class="empty"><b aria-hidden="true">📡</b>OpenStreetMap est saturé pour le moment.<br><button type="button" class="btn btn-ghost" id="trails-retry">Réessayer</button></div>`
      : `<div class="empty"><b aria-hidden="true">🌲</b>Aucun sentier pour ce niveau d'équipement dans ce rayon.<br>Élargissez le rayon, ou ajoutez une balade dans « Proposer ».</div>`;
  $('#trails-retry')?.addEventListener('click', () => loadTrails(true));
  const ok = n('manuel') + n('assist') + n('elec');
  $('#walks-count').textContent = state.walkFavOnly
    ? `${list.length} favori${list.length > 1 ? 's' : ''}`
    : `${all.length} sentier${all.length > 1 ? 's' : ''} autour de ${state.city} · ${ok} adapté${ok > 1 ? 's' : ''} au fauteuil (manuel ${n('manuel')} · 3e roue ${n('assist')} · électrique ${n('elec')})${n('joelette') ? ` · ${n('joelette')} en joëlette` : ''} · ${n('inconnu')} à vérifier · ${n('non')} non adapté${n('non') > 1 ? 's' : ''}`
      + (all.some((w) => w.source === 'geotrek') ? ` · dont ${all.filter((w) => w.source === 'geotrek').length} vérifié${all.filter((w) => w.source === 'geotrek').length > 1 ? 's' : ''} par un parc 🏛` : '')
      + (list.length !== all.length ? ` — ${list.length} affiché${list.length > 1 ? 's' : ''}` : '');
  if (state.view === 'map') renderWalksMap(list);
}

/* ---------------------------------------------------------------------
   10-A. SENTIERS DE RANDONNÉE — partout en France (OpenStreetMap)
   Tous les itinéraires balisés (GR, PR, sentiers locaux, voies vertes) autour de la ville choisie.
   Évaluation fauteuil à partir de chaque tronçon : revêtement, état, marches, difficulté montagne.
   La pente réelle est calculée à l'ouverture de la fiche (altimétrie IGN).
   --------------------------------------------------------------------- */
const TRAIL_CACHE_DAYS = 7;
// [Maintenance] mêmes miroirs que l'annuaire ; VK Maps (maps.mail.ru, sans limite de requêtes) reste en tête pour les grosses requêtes
const TRAIL_SERVERS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://ovp.dresel.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const PAVED = /^(asphalt|concrete|concrete:plates|concrete:lanes|paving_stones|paved|metal|rubber|tartan|wood)$/;
const COMPACT = /^(compacted|fine_gravel)$/;
const ROUGH = /^(gravel|unpaved|ground|dirt|earth|grass|sand|mud|pebblestone|rock|stone|sett|cobblestone|unhewn_cobblestone|woodchips|grass_paver|shells)$/;
const ROADS = /^(residential|tertiary|secondary|primary|unclassified|living_street|service|pedestrian|cycleway)$/;

async function cityCenter(city) {
  const key = `rs:center:${norm(city)}`;
  const c = ls.get(key, null); if (c) return c;
  let pos = null;
  try {
    const [r] = await (await fetch(`https://geo.api.gouv.fr/communes?nom=${encodeURIComponent(city)}&fields=nom,centre&boost=population&limit=1`)).json();
    if (r?.centre?.coordinates) pos = { lat: r.centre.coordinates[1], lon: r.centre.coordinates[0] };
  } catch { /* hors ligne */ }
  if (!pos) {
    // [Maintenance] secours Nominatim protégé : hors ligne, on renvoie null au lieu d'une exception non gérée
    try {
      const [n] = await (await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=fr&q=${encodeURIComponent(city)}`)).json();
      if (n) pos = { lat: +n.lat, lon: +n.lon };
    } catch { /* hors ligne */ }
  }
  // [Hors ligne] centre d'Angers connu d'avance : le repli « centre-ville » du mode « Autour de moi » marche même sans réseau
  if (!pos && norm(city) === 'angers') return { lat: 47.4712, lon: -0.5518 };
  if (pos) ls.set(key, pos);
  return pos;
}

function trailsQuery({ lat, lon }, km) {
  const a = `around:${km * 1000},${lat.toFixed(5)},${lon.toFixed(5)}`;
  return `[out:json][timeout:150];
(
  rel(${a})["type"="route"]["route"~"^(hiking|foot|walking)$"];
  rel(${a})["type"="route"]["route"="bicycle"]["name"~"[Vv]oie [Vv]erte|[Hh]alage|[Cc]oulée [Vv]erte"];
)->.r;
.r out body center;
way(r.r)(${a})->.w;
.w convert w ::id=id(), ::geom=center(geom()), len=length(), hw=t["highway"], sf=t["surface"], sm=t["smoothness"], wc=t["wheelchair"], inc=t["incline"], sac=t["sac_scale"], tt=t["tracktype"];
out geom;`;
}

// Interroge plusieurs serveurs, puis réessaie une fois après une pause (Overpass est souvent saturé)
async function overpassTrails(query) {
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const url of overpassOrder(TRAIL_SERVERS)) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90000);
      try {
        const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctrl.signal });
        const txt = await res.text();
        if (res.ok && txt.trimStart().startsWith('{')) { const json = JSON.parse(txt); overpassRemember(url); return json; }
      } catch { /* serveur suivant */ } finally { clearTimeout(timer); }
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error('Overpass indisponible');
}

function wayClass(t) {
  if (t.wc === 'no' || t.hw === 'steps') return 'block';
  if (/^(bad|very_bad|horrible|very_horrible|impassable)$/.test(t.sm || '')) return 'rough';
  if (t.sf) { if (PAVED.test(t.sf)) return 'paved'; if (COMPACT.test(t.sf)) return 'compact'; if (ROUGH.test(t.sf)) return 'rough'; }
  if (t.tt === 'grade1') return 'paved';
  if (t.tt === 'grade2') return 'compact';
  if (/grade[345]/.test(t.tt || '')) return 'rough';
  if (ROADS.test(t.hw || '')) return 'paved';
  return 'unknown';
}

function evalTrail(ways) {
  const by = { paved: 0, compact: 0, rough: 0, unknown: 0 };
  let tot = 0, steps = 0, mountain = false, road = 0, inclMax = 0;
  for (const w of ways) {
    const len = +w.len || 0; tot += len;
    const c = wayClass(w);
    if (c === 'block') { steps++; continue; }
    by[c] += len;
    if (w.sac && w.sac !== 'hiking') mountain = true;
    if (/^(primary|secondary|tertiary)$/.test(w.hw || '')) road += len;
    const inc = parseFloat(String(w.inc || '').replace(',', '.'));
    if (/%/.test(w.inc || '') && Number.isFinite(inc)) inclMax = Math.max(inclMax, Math.abs(inc));
  }
  const sh = (k) => (tot ? by[k] / tot : 0);
  let level;
  if (steps || mountain) level = 'non';
  else if (1 - sh('unknown') < 0.6) level = 'inconnu';
  else if (sh('paved') >= 0.85 && inclMax <= 6) level = 'manuel';
  else if (sh('paved') + sh('compact') >= 0.8) level = 'assist';
  else if (sh('paved') + sh('compact') >= 0.6) level = 'elec';
  else level = 'non';
  return { km: tot / 1000, level, shares: { paved: sh('paved'), compact: sh('compact'), rough: sh('rough'), unknown: sh('unknown') }, steps, mountain, road: tot ? road / tot : 0, inclMax };
}

const pct = (x) => Math.round(x * 100);
function surfaceSummary(s) {
  return [[s.paved, 'enrobé'], [s.compact, 'stabilisé'], [s.rough, 'terre / gravier / herbe'], [s.unknown, 'non renseigné']]
    .filter(([v]) => pct(v) >= 3).map(([v, t]) => `${pct(v)} % ${t}`).join(' · ') || 'revêtement non renseigné';
}

const NETWORKS = { iwn: 'Itinéraire international', nwn: 'GR — grande randonnée', rwn: 'GR de Pays / itinéraire régional', lwn: 'Sentier local (PR)' };
function trailItem(rel, ways, center) {
  const t = rel.tags || {};
  const ev = evalTrail(ways);
  // Point d'accès : le tronçon le plus proche du centre-ville
  let best = null;
  for (const w of ways) {
    const g = w.geometry?.coordinates || (w.center ? [w.center.lon, w.center.lat] : null);
    if (!g) continue;
    const d = metres({ lat: g[1], lon: g[0] }, center);
    if (!best || d < best.d) best = { d, lat: g[1], lon: g[0] };
  }
  const lat = best?.lat ?? rel.center?.lat, lon = best?.lon ?? rel.center?.lon;
  const isGreen = t.route === 'bicycle';
  const kindLabel = isGreen ? 'Voie verte' : t.route === 'hiking' ? 'Randonnée' : 'Promenade';
  const slope = ls.get(`rs:slope:${rel.id}`, null);
  let level = ev.level;
  if (slope != null) level = slopeAdjust(level, slope);
  return {
    id: `trail-${rel.id}`, kind: 'walk', source: 'osm-trail', osmRel: rel.id,
    title: t.name || (t.ref && t.from && t.to ? `${t.ref} : ${t.from} → ${t.to}` : t.ref ? `Sentier ${t.ref}` : t.from && t.to ? `${t.from} → ${t.to}` : t['name:fr'] || t.description?.slice(0, 60) || `${kindLabel} sans nom`), kindLabel,
    emoji: isGreen ? '🚲' : t.route === 'hiking' ? '🥾' : '🚶',
    g: isGreen ? ['#2b9348', '#00b4d8'] : t.route === 'hiking' ? ['#606c38', '#bc6c25'] : ['#0077b6', '#2b9348'],
    city: state.city, lat, lon, near: best?.d ?? 99999,
    distance: ev.km.toFixed(1), slope: slope != null ? Math.round(slope) : '', surface: surfaceSummary(ev.shares),
    level, evalLevel: ev.level, ev, steps: ev.steps, network: NETWORKS[t.network] || (t.ref ? `Balisage ${t.ref}` : ''),
    wcTag: t.wheelchair || '', description: t.description || t.note || '', operator: t.operator || '',
    totalKm: t.distance || '', seedConfirmations: 0,
  };
}

// Pente réelle (IGN) : abaisse le niveau si nécessaire
function slopeAdjust(level, slope) {
  const rank = { manuel: 1, assist: 2, elec: 3, inconnu: 8, non: 9 };
  const bySlope = slope <= 5 ? 'manuel' : slope <= 8 ? 'assist' : slope <= 12 ? 'elec' : 'non';
  return rank[bySlope] > (rank[level] || 0) && rank[level] <= 3 ? bySlope : level;
}

/* ---------------------------------------------------------------------
   10-B. GEOTREK — randonnées officielles des parcs et départements
   Geotrek est l'outil libre des parcs nationaux / régionaux et départements. Leur API publique
   indique l'accessibilité saisie par les gestionnaires (fauteuil roulant, joëlette, pente, largeur…).
   Ajoutez une instance ici (adresse de son Geotrek-admin) : elle sera interrogée autour de la ville.
   --------------------------------------------------------------------- */
const GEOTREK_INSTANCES = [
  { api: 'https://geotrek-admin.ecrins-parcnational.fr/api/v2', producer: 'Parc national des Écrins', portal: 'https://destination.ecrins-parcnational.fr' },
  { api: 'https://geotrek.tourisme-pyrenees-mediterranee.fr/api/v2', producer: 'Pyrénées-Méditerranée Tourisme', portal: 'https://rando.tourisme-pyrenees-mediterranee.fr' },
  { api: 'https://geotrek-admin.cevennes-parcnational.net/api/v2', producer: 'Parc national des Cévennes', portal: 'https://destination.cevennes-parcnational.fr' },
  { api: 'https://geotrek.guadeloupe-parcnational.fr/api/v2', producer: 'Parc national de la Guadeloupe', portal: 'https://rando.guadeloupe-parcnational.fr' },
];
const GT_FIELDS = 'id,name,departure,length_2d,ascent,max_elevation,duration,departure_geom,accessibilities,accessibility_slope,accessibility_width,accessibility_covering,accessibility_exposure,accessibility_signage,accessibility_advice,description_teaser,pdf,attachments';
const plain = (html) => { const d = document.createElement('div'); d.innerHTML = String(html || ''); return (d.textContent || '').replace(/\s+/g, ' ').trim(); };

async function geotrekAccessIds(inst) {
  const key = `rs:gtacc:${inst.api}`;
  const c = ls.get(key, null); if (c) return c;
  const j = await (await fetch(`${inst.api}/trek_accessibility/?language=fr`)).json();
  const ids = { wheel: [], joel: [], th: [] };
  for (const a of j.results || []) {
    if (/fauteuil/i.test(a.name)) ids.wheel.push(a.id);
    else if (/jo[eë]lette/i.test(a.name)) ids.joel.push(a.id);
    else if (/handicap|pmr/i.test(a.name)) ids.th.push(a.id);
  }
  ls.set(key, ids);
  return ids;
}

function geotrekLevel(t, ids) {
  const acc = t.accessibilities || [];
  const has = (list) => acc.some((a) => list.includes(a));
  const text = `${plain(t.accessibility_covering)} ${plain(t.accessibility_advice)}`.toLowerCase();
  if (has(ids.wheel) || has(ids.th)) {
    if (/tout[- ]terrain|joëlette|joelette/.test(text)) return 'elec';
    if (/enrob|bitum|goudron|béton|beton|asphalt/.test(text) && !/stabilis|gravier|terre/.test(text)) return 'manuel';
    return 'assist';
  }
  if (has(ids.joel)) return 'joelette';
  return null;
}

async function loadGeotrek(center, km) {
  const dLat = km / 111, dLon = km / (111 * Math.cos(center.lat * Math.PI / 180));
  const bbox = [center.lon - dLon, center.lat - dLat, center.lon + dLon, center.lat + dLat].map((v) => v.toFixed(4)).join(',');
  const res = await Promise.allSettled(GEOTREK_INSTANCES.map(async (inst) => {
    const ids = await geotrekAccessIds(inst);
    const all = [...ids.wheel, ...ids.joel, ...ids.th];
    if (!all.length) return [];
    const url = `${inst.api}/trek/?language=fr&page_size=100&in_bbox=${bbox}&accessibilities=${all.join(',')}&fields=${GT_FIELDS}`;
    const j = await (await fetch(url)).json();
    return (j.results || []).map((t) => {
      const level = geotrekLevel(t, ids);
      const g = t.departure_geom?.coordinates || t.departure_geom;
      if (!level || !Array.isArray(g)) return null;
      const slopeNum = (plain(t.accessibility_slope).match(/(\d+(?:[.,]\d+)?)\s*%/) || [])[1];
      return {
        id: `gt-${new URL(inst.api).host}-${t.id}`, kind: 'walk', source: 'geotrek', gtApi: inst.api, gtId: t.id,
        producer: inst.producer, portal: inst.portal, kindLabel: 'Rando officielle', emoji: '🏞️', g: ['#1b4332', '#52b788'],
        title: plain(t.name), city: plain(t.departure).length <= 30 && plain(t.departure) ? plain(t.departure) : state.city, departure: plain(t.departure), lat: g[1], lon: g[0],
        near: metres({ lat: g[1], lon: g[0] }, center),
        distance: ((t.length_2d || 0) / 1000).toFixed(1), slope: slopeNum ? Math.round(parseFloat(slopeNum.replace(',', '.'))) : '',
        surface: plain(t.accessibility_covering) || 'Revêtement : voir la fiche', level, evalLevel: level,
        ascent: t.ascent, duration: t.duration, maxAlt: t.max_elevation,
        acc: { slope: plain(t.accessibility_slope), width: plain(t.accessibility_width), covering: plain(t.accessibility_covering),
          exposure: plain(t.accessibility_exposure), signage: plain(t.accessibility_signage), advice: plain(t.accessibility_advice) },
        description: plain(t.description_teaser), pdf: safeUrl(t.pdf || ''),
        image: safeUrl(t.attachments?.find((a) => a.type === 'image')?.thumbnail || ''),
        seedConfirmations: 0,
      };
    }).filter(Boolean);
  }));
  return res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}

async function loadTrails(force = false) {
  const city = state.city, km = state.trailsRadius;
  const key = `rs:trails3:${norm(city)}:${km}`;
  const cached = ls.get(key, null);
  if (!force && cached && Date.now() - cached.t < TRAIL_CACHE_DAYS * 864e5) {
    state.trails = cached.items.map((w) => { const s = ls.get(`rs:slope:${w.osmRel}`, null); return s != null ? { ...w, slope: Math.round(s), level: slopeAdjust(w.evalLevel, s) } : w; });
    state.trailsStatus = 'ok'; renderWalks(); return;
  }
  state.trails = cached?.items || []; state.trailsStatus = 'loading'; renderWalks();
  let official = [];
  try {
    const center = await cityCenter(city);
    if (!center) throw new Error('Ville introuvable');
    // Randos officielles (Geotrek) : rapides, affichées dès qu'elles arrivent
    official = await loadGeotrek(center, km).catch(() => []);
    if (official.length && state.city === city) { state.trails = [...official, ...state.trails.filter((t) => t.source !== 'geotrek')]; renderWalks(); }
    const json = await overpassTrails(trailsQuery(center, km));
    const ways = new Map(), rels = [];
    for (const el of json.elements || []) {
      if (el.type === 'relation') rels.push(el);
      else ways.set(+(el.id ?? el.tags?.id), { ...el.tags, geometry: el.geometry, center: el.center });
    }
    const items = rels.map((r) => {
      const local = (r.members || []).filter((m) => m.type === 'way' && ways.has(m.ref)).map((m) => ways.get(m.ref));
      return local.length ? trailItem(r, local, center) : null;
    }).filter((w) => w && +w.distance >= 0.3);
    if (state.city !== city) return;
    state.trails = [...official, ...items]; state.trailsStatus = 'ok';
    try { ls.set(key, { t: Date.now(), items: state.trails }); } catch { /* quota */ }
  } catch (err) {
    console.warn('[Sentiers]', err);
    if (state.city !== city) return;
    if (official.length) state.trails = [...official, ...state.trails.filter((t) => t.source !== 'geotrek')];
    state.trailsStatus = state.trails.length ? 'ok' : 'error';
    if (state.trails.length) toast(official.length ? 'OpenStreetMap saturé : randos officielles seulement' : 'OpenStreetMap saturé : sentiers en cache');
  }
  renderWalks();
}

// Géométrie + pente (IGN) d'un sentier, à l'ouverture de sa fiche
async function trailDetails(w) {
  const center = await cityCenter(w.city);
  if (!center) throw new Error('Ville introuvable'); // [Maintenance] évite « center is null » hors ligne
  const a = `around:${state.trailsRadius * 1000},${center.lat.toFixed(5)},${center.lon.toFixed(5)}`;
  const json = await overpassTrails(`[out:json][timeout:60];rel(${w.osmRel});way(r)(${a});out geom;`);
  const lines = (json.elements || []).filter((e) => e.geometry?.length > 1).map((e) => e.geometry.map((p) => [p.lat, p.lon]));
  return { lines };
}

async function trailSlope(lines) {
  // Échantillonne jusqu'à ~180 points répartis sur les tronçons, segments d'au moins 25 m
  const pts = [], segs = [];
  const total = lines.reduce((n, l) => n + l.length, 0);
  const step = Math.max(1, Math.ceil(total / 180));
  for (const l of lines) {
    let last = null, acc = 0;
    l.forEach((p, i) => {
      if (last) acc += metres({ lat: last[0], lon: last[1] }, { lat: p[0], lon: p[1] });
      last = p;
      if (i === 0 || i === l.length - 1 || (i % step === 0 && acc >= 25)) {
        if (i > 0 && pts.length) segs.push([pts.length - 1, pts.length, acc]);
        pts.push(p); acc = 0;
      }
    });
  }
  if (pts.length < 2) return null;
  const q = `lon=${pts.map((p) => p[1].toFixed(6)).join('|')}&lat=${pts.map((p) => p[0].toFixed(6)).join('|')}`;
  const j = await (await fetch(`https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json?${q}&resource=ign_rge_alti_wld&zonly=true`)).json();
  const z = j.elevations;
  if (!z?.length) return null;
  let max = 0, climb = 0;
  for (const [i0, i1, d] of segs) {
    if (d < 25 || z[i0] < -100 || z[i1] < -100) continue;
    const dz = z[i1] - z[i0];
    max = Math.max(max, Math.abs(dz) / d * 100);
    if (dz > 0) climb += dz;
  }
  return { max, climb };
}

function tileLayer() {
  return L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    // Requêtes CORS : le service worker met en cache de vraies réponses. Sans cela, chaque tuile « opaque »
    // compte pour plusieurs Mo dans le quota de stockage du navigateur (Chrome), qui saturait vite.
    crossOrigin: true,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  });
}
const pinIcon = (txt, cls = '') => L.divIcon({ className: '', html: `<div class="pin ${cls}" aria-hidden="true">${txt}</div>`, iconSize: [38, 38], iconAnchor: [19, 19], popupAnchor: [0, -18] });

/* Leaflet (≈ 150 Ko) n'est plus chargé à l'ouverture : seulement au premier affichage d'une carte */
let leafletP = null;
function ensureLeaflet() {
  if (typeof L !== 'undefined') return Promise.resolve(true);
  leafletP ||= new Promise((resolve) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
    document.head.append(css);
    const js = document.createElement('script');
    js.src = 'vendor/leaflet/leaflet.js';
    js.onload = () => resolve(true);
    js.onerror = () => { leafletP = null; resolve(false); };
    document.head.append(js);
  });
  return leafletP;
}

let walksLayer;
function renderWalksMap(list) {
  if (typeof L === 'undefined') { ensureLeaflet().then((ok) => ok && renderWalksMap()); return; }
  list ??= filteredWalks();
  if (!state.map) {
    state.map = L.map('walks-map', { zoomControl: true }).setView([47.468, -0.565], 13);
    tileLayer().addTo(state.map);
  }
  walksLayer?.remove();
  walksLayer = L.layerGroup().addTo(state.map);
  const bounds = [];
  for (const w of list) {
    if (w.route?.length > 1) L.polyline(w.route, { color: '#d4ff3a', weight: 5, opacity: .9 }).addTo(walksLayer);
    const m = L.marker([w.lat, w.lon], { icon: pinIcon(w.emoji || '🌲'), title: w.title, alt: w.title, keyboard: true }).addTo(walksLayer);
    m.bindPopup(`<strong>${esc(w.title)}</strong><br>${esc(w.distance)} km · pente ${esc(w.slope)} %<br><a href="#walk/${encodeURIComponent(w.id)}">Voir la fiche</a>`);
    bounds.push([w.lat, w.lon]);
    if (w.parking?.lat) {
      L.marker([w.parking.lat, w.parking.lon], { icon: pinIcon('P', 'parking'), title: `Parking PMR : ${w.parking.label}`, alt: 'Parking PMR' })
        .bindPopup(`🅿️ ${esc(w.parking.label)}`).addTo(walksLayer);
    }
  }
  setTimeout(() => {
    state.map.invalidateSize();
    if (bounds.length) state.map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
  }, 50);
}

function setView(v) {
  state.view = v;
  $('#view-list').setAttribute('aria-pressed', String(v === 'list'));
  $('#view-map').setAttribute('aria-pressed', String(v === 'map'));
  $('#walks-list').hidden = v !== 'list';
  $('#walks-map').hidden = v !== 'map';
  if (v === 'map') renderWalksMap();
}

/* ---------------------------------------------------------------------
   10 bis. BARS & SALLES (OpenStreetMap / Overpass)
   L'accessibilité vient des tags OSM : wheelchair=yes|limited|no, toilets:wheelchair=yes|no.
   Tout le monde peut corriger ces infos sur openstreetmap.org (lien dans chaque fiche).
   --------------------------------------------------------------------- */
const PCATS = {
  bar: { label: 'Bars & clubs', emoji: '🍻', g: ['#ff9f1c', '#ff4fa0'] },
  salle: { label: 'Salles & concerts', emoji: '🎸', g: ['#5b2bff', '#ff4fa0'] },
  expo: { label: 'Expos & musées', emoji: '🖼️', g: ['#2b9348', '#00b4d8'] },
  scene: { label: 'Théâtres & cinés', emoji: '🎭', g: ['#6a040f', '#e85d04'] },
};
const OSM_CAT = {
  bar: 'bar', pub: 'bar', biergarten: 'bar', nightclub: 'bar',
  music_venue: 'salle', events_venue: 'salle', concert_hall: 'salle', arts_centre: 'salle', exhibition_centre: 'salle',
  theatre: 'scene', cinema: 'scene',
  museum: 'expo', gallery: 'expo',
  stadium: 'salle', community_centre: 'salle', conference_centre: 'salle', music_school: 'salle',
};
const WHEEL = {
  yes: { cls: 'ok', txt: 'Accès fauteuil', ico: '♿', rank: 0 },
  limited: { cls: 'warn', txt: 'Accès partiel', ico: '⚠️', rank: 1 },
  no: { cls: 'no', txt: 'Non accessible', ico: '❌', rank: 3 },
  unknown: { cls: 'info', txt: 'Accès non renseigné', ico: '❓', rank: 2 },
};
const wheelOf = (p) => WHEEL[p.wheelchair] || WHEEL.unknown;

function overpassQuery(city) {
  const c = city.replace(/["\\]/g, '');
  return `[out:json][timeout:25];
area["name"="${c}"]["boundary"="administrative"]["admin_level"="8"]->.a;
(
  nwr["amenity"~"^(bar|pub|biergarten|nightclub|music_venue|events_venue|concert_hall|arts_centre|exhibition_centre|theatre|cinema)$"]["name"](area.a);
  nwr["tourism"~"^(museum|gallery)$"]["name"](area.a);
);
out center tags;`;
}

// Grandes salles souvent situées juste hors des limites communales (Parc des Expos, Amphitéa, Arena Loire, stades) :
// 2e requête légère, dans un rectangle élargi autour des lieux déjà trouvés.
function bigVenuesQuery(places) {
  const lats = places.map((p) => p.lat), lons = places.map((p) => p.lon);
  const pad = 0.05;
  const bb = [Math.min(...lats) - pad, Math.min(...lons) - pad, Math.max(...lats) + pad, Math.max(...lons) + pad].map((v) => v.toFixed(4)).join(',');
  return `[out:json][timeout:20];
(
  nwr["building"="exhibition_centre"]["name"](${bb});
  nwr["amenity"="exhibition_centre"]["name"](${bb});
  way["leisure"="stadium"]["name"](${bb});
  way["amenity"="community_centre"]["name"~"Arena",i](${bb});
);
out center tags;`;
}

// Requêtes « en relais » : si un miroir n'a pas répondu après 6 s, le suivant est lancé en parallèle,
// et la première réponse valide gagne (les autres sont annulées). Avant, un miroir en panne faisait
// attendre tout le délai (20 à 35 s) avant d'essayer le suivant.
const OVERPASS_HEDGE_MS = 6000;
function overpassFetch(query, timeoutMs = 20000) {
  const urls = overpassOrder(OVERPASS_URLS);
  const ctrls = [];
  return new Promise((resolve, reject) => {
    let started = 0, failed = 0, done = false, lastErr = new Error('Overpass indisponible'), hedge;
    const finish = () => { done = true; clearTimeout(hedge); ctrls.forEach((c) => c.abort()); };
    const launch = () => {
      if (done || started >= urls.length) return;
      const url = urls[started++];
      const ctrl = new AbortController(); ctrls.push(ctrl);
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctrl.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
          const json = await res.json();
          if (!Array.isArray(json?.elements)) throw new Error('Overpass : réponse invalide'); // remarque d'erreur / page HTML
          if (done) return;
          overpassRemember(url); finish(); resolve(json);
        })
        .catch((err) => {
          if (done) return;
          lastErr = err; failed++;
          if (failed >= urls.length) { finish(); reject(lastErr); } else launch(); // échec franc : relais immédiat
        })
        .finally(() => clearTimeout(timer));
      clearTimeout(hedge);
      hedge = setTimeout(launch, OVERPASS_HEDGE_MS);
    };
    launch();
  });
}

function mapOsm(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
  const kindTag = t.amenity || t.tourism || (t.leisure === 'stadium' ? 'stadium' : t.building === 'exhibition_centre' ? 'exhibition_centre' : '');
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  return {
    id: `osm-${el.type}-${el.id}`, kind: 'place', source: 'osm',
    osmType: el.type, osmId: el.id, osmKind: kindTag,
    pcat: OSM_CAT[kindTag] || 'salle',
    title: t.name, lat, lon,
    address: street, city: t['addr:city'] || state.city,
    // « designated » (aménagé exprès) vaut « yes » : il était auparavant compté comme non renseigné
    wheelchair: t.wheelchair === 'designated' ? 'yes' : ['yes', 'limited', 'no'].includes(t.wheelchair) ? t.wheelchair : 'unknown',
    wc: ['yes', 'designated'].includes(t['toilets:wheelchair']) ? 'oui' : t['toilets:wheelchair'] === 'no' ? 'non' : 'averifier',
    wheelNote: t['wheelchair:description:fr'] || t['wheelchair:description'] || '',
    hours: t.opening_hours || '',
    website: safeUrl(t.website || t['contact:website'] || ''),
    genres: t['music:genre'] || t.genre || t.music || '', // style musical renseigné dans OSM (rare)
    seedConfirmations: 0,
  };
}

/* ---- Style musical des lieux ----
   OSM ne le renseigne presque jamais : on le déduit de 4 sources, de la plus sûre à la moins sûre. */
const CURATED_STYLES = { // salles dont la programmation est connue (Angers)
  'osm-way-126923035': ['rock', 'electro', 'rap', 'reggae', 'metal'], // Le Chabada (scène de musiques actuelles)
  'osm-way-557669840': ['rock', 'electro', 'rap'],                     // Studios des Abattoirs (Chabada)
  'osm-way-126922649': ['classique'],                                  // Grand Théâtre
  'osm-way-1000278014': ['classique', 'jazz'],                         // Conservatoire à Rayonnement Régional
  'osm-way-126914066': ['classique', 'pop'],                           // Centre de congrès (ONPL, concerts)
  'osm-way-85337896': ['pop', 'rap', 'rock'],                          // Amphitéa 4000
  'osm-way-1095019266': ['pop', 'rap', 'rock', 'electro'],             // Parc des Expositions
  'osm-way-457854949': ['pop', 'rap', 'rock'],                         // Arena Loire
};
const MUSIC_KINDS = new Set(['bar', 'pub', 'biergarten', 'nightclub', 'music_venue', 'concert_hall', 'arts_centre', 'events_venue', 'theatre', 'music_school']);
const metres = (a, b) => Math.hypot((a.lat - b.lat) * 110540, (a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180));

// Renvoie Map(id du lieu → { styles:Set, from:Set }) ; recalculé à chaque rendu (rapide : ~150 lieux × ~400 sorties)
function placeStyles(places = state.places) {
  const out = new Map();
  for (const p of places) {
    const styles = new Set(), from = new Set();
    const add = (id, src) => { if (id) { styles.add(id); from.add(src); } };
    (CURATED_STYLES[p.id] || []).forEach((id) => add(id, 'salle connue'));
    String(p.genres || '').split(/[;,]/).forEach((g) => add(matchStyle(g), 'OpenStreetMap'));
    if (MUSIC_KINDS.has(p.osmKind)) add(matchStyle(p.title), 'nom du lieu');
    if (p.osmKind === 'nightclub') add('electro', 'type de lieu');
    if (p.osmKind === 'music_school') add('classique', 'type de lieu');
    const pn = norm(p.title);
    for (const e of state.events) {
      if (!e.style) continue;
      const vn = norm(e.venue || '');
      const sameName = vn && pn.length > 3 && (vn.includes(pn) || pn.includes(vn));
      const near = Number.isFinite(+e.lat) && Number.isFinite(p.lat) && metres({ lat: +e.lat, lon: +e.lon }, p) < 25;
      if (sameName || near) add(e.style, 'concerts à l\'agenda');
    }
    out.set(p.id, { styles, from });
  }
  return out;
}

// Instantanés OpenStreetMap livrés avec l'app : affichage immédiat, même si Overpass est saturé.
// Régénérer de temps en temps (voir README) ; ajoutez d'autres villes ici.
// Fichier : { rows: [[type n/w/r, osmId, genre, nom, lat, lon, fauteuil y/l/n, WC PMR o/n, adresse, site], …] }
// (ou { elements: [...] } au format de réponse Overpass)
const PLACES_SNAPSHOTS = { angers: 'data/lieux-angers.json' };

const SNAP_TYPES = { n: 'node', w: 'way', r: 'relation' };
const SNAP_W = { y: 'yes', l: 'limited', n: 'no' };
function rowToElement([t, id, genre, name, lat, lon, w, wc, addr, site]) {
  const tags = { name };
  if (genre === 'museum' || genre === 'gallery') tags.tourism = genre;
  else if (genre === 'stadium') tags.leisure = 'stadium';
  else tags.amenity = genre;
  if (SNAP_W[w]) tags.wheelchair = SNAP_W[w];
  if (wc === 'o') tags['toilets:wheelchair'] = 'yes';
  if (wc === 'n') tags['toilets:wheelchair'] = 'no';
  if (addr) tags['addr:street'] = addr;
  if (site) tags.website = `https://${site}`;
  return { type: SNAP_TYPES[t] || 'node', id, lat, lon, tags };
}

async function loadSnapshot(city) {
  const url = PLACES_SNAPSHOTS[norm(city)];
  if (!url) return [];
  try {
    const snap = await (await fetch(url)).json();
    return placesFromElements(snap.rows ? snap.rows.map(rowToElement) : (snap.elements || []));
  } catch { return []; }
}

// Fusionne deux listes de lieux sans doublons (même identifiant OSM ou même nom + catégorie)
function mergePlaces(primary, extra) {
  const ids = new Set(primary.map((p) => p.id));
  const names = new Set(primary.map((p) => norm(p.title) + p.pcat));
  return [...primary, ...extra.filter((p) => !ids.has(p.id) && !names.has(norm(p.title) + p.pcat))];
}

function placesFromElements(elements) {
  const seen = new Set();
  return elements.map(mapOsm)
    .filter((p) => p.title && Number.isFinite(p.lat) && !seen.has(norm(p.title) + p.pcat) && seen.add(norm(p.title) + p.pcat));
}

async function loadPlaces(force = false) {
  const city = state.city;
  const key = `rs:places2:${norm(city)}`;
  const cached = ls.get(key, null);
  if (!force && cached && Date.now() - cached.t < PLACES_CACHE_HOURS * 3600e3) {
    state.places = cached.items; state.placesStatus = 'ok'; renderPlaces(); return;
  }

  // 1) Affichage immédiat : instantané fourni avec l'app (+ ancien cache s'il existe)
  state.placesStatus = 'loading';
  const snapshot = await loadSnapshot(city);
  if (state.city !== city) return;
  state.places = mergePlaces(cached?.items || [], snapshot);
  const shown = state.places.length > 0;
  state.placesStatus = shown ? 'ok' : 'loading';
  renderPlaces();

  // 2) Mise à jour depuis OpenStreetMap (Overpass), en arrière-plan si on affiche déjà quelque chose
  try {
    const json = await overpassFetch(overpassQuery(city), 40000);
    let elements = json.elements || [];
    const first = elements.map(mapOsm).filter((p) => Number.isFinite(p.lat));
    if (first.length) {
      try {
        elements = elements.concat((await overpassFetch(bigVenuesQuery(first), 25000)).elements || []);
      } catch { /* non bloquant */ }
    }
    const fresh = mergePlaces(placesFromElements(elements), snapshot);
    if (fresh.length) ls.set(key, { t: Date.now(), items: fresh });
    if (state.city !== city) return; // l'utilisateur a changé de ville entre-temps
    if (fresh.length || !shown) state.places = fresh;
    state.placesStatus = 'ok';
  } catch (err) {
    console.warn('[Overpass]', err);
    if (state.city !== city) return;
    if (!shown) state.placesStatus = 'error';
  }
  renderPlaces();
}

function filteredPlaces() {
  let list = state.pFav ? Object.values(Favs.all()).filter((f) => kindOf(f) === 'place') : state.places;
  if (state.pcat !== 'all') list = list.filter((p) => p.pcat === state.pcat);
  if (state.pStyles.size) {
    const ps = placeStyles(list);
    list = list.filter((p) => [...ps.get(p.id).styles].some((s) => state.pStyles.has(s)));
  }
  if (state.pAccess) list = list.filter((p) => p.wheelchair === 'yes' || p.wheelchair === 'limited' || trustOf(p) === 'communaute');
  if (state.pVerified) list = list.filter((p) => trustOf(p) === 'communaute');
  const nights = nightsOn(state.pDay);
  if (state.pNight) list = list.filter((p) => nights.has(p.id));
  return [...list].sort((a, b) =>
    nights.has(b.id) - nights.has(a.id) // les lieux qui ont une soirée ce jour-là d'abord
    || (trustOf(b) === 'communaute') - (trustOf(a) === 'communaute')
    || wheelOf(a).rank - wheelOf(b).rank
    || a.title.localeCompare(b.title, 'fr'));
}

function placeCard(p, st, nights = nightsOn(state.pDay)) {
  const c = PCATS[p.pcat] || PCATS.salle;
  const w = wheelOf(p);
  const styles = [...(st?.styles || [])];
  const evs = nights.get(p.id) || [];
  const night = evs[0];
  const link = nightLink(night, p);
  return `
  <div class="place-wrap${link ? ' has-actions' : ''}">
  <a class="card card-place" href="#place/${encodeURIComponent(p.id)}">
    <div class="place-ico" style="--g1:${c.g[0]};--g2:${c.g[1]}" aria-hidden="true">${c.emoji}</div>
    <div class="card-body">
      <p class="card-cat">${esc(c.label)}${Favs.has(p.id) ? ' · ⭐' : ''}</p>
      <h2 class="card-title">${esc(p.title)}</h2>
      ${p.address ? `<p class="card-meta">📍 ${esc(p.address)}</p>` : ''}
      ${styles.length ? `<p class="card-meta">🎵 ${esc(styles.map(styleLabel).join(' · '))}</p>` : ''}
      ${night ? `<div class="night">
        <p class="night-title"><span aria-hidden="true">🎶</span> ${esc(capitalize(dayLabel(state.pDay)))} · ${esc(fmtTime.format(night.start))}${night.style ? ` · ${esc(styleLabel(night.style))}` : ''}</p>
        <p class="night-name">${esc(night.title)}${evs.length > 1 ? ` <span class="help">(+${evs.length - 1} autre${evs.length > 2 ? 's' : ''})</span>` : ''}</p>
        <ul class="badges">${li(priceBadge(night, { inSheet: true }))}${night.pmr?.companionFree === true ? li(companionBadge(true)) : ''}</ul>
      </div>` : `<p class="card-meta no-night">Pas de soirée annoncée ${esc(dayLabel(state.pDay))}</p>`}
      <ul class="badges" aria-label="Accessibilité">
        <li><span class="badge ${w.cls}"><span aria-hidden="true">${w.ico}</span> ${w.txt}</span></li>
        ${p.wc === 'oui' ? '<li><span class="badge ok">🚻 WC PMR</span></li>' : ''}
        ${li(trustBadge(p))}
      </ul>
    </div>
  </a>
  ${link ? `<div class="place-actions">
    <a class="btn ${link.primary ? 'btn-ticket' : 'btn-ghost'} btn-block" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${link.label}<span class="sr-only"> — ${esc(p.title)} (nouvel onglet)</span></a>
  </div>` : ''}
  </div>`;
}

/* ---------------------------------------------------------------------
   SOIRÉES DU JOUR DANS LES LIEUX
   Les événements musicaux de l'agenda (OpenAgenda + fiches de la communauté) sont rattachés
   à leur lieu (placeForEvent) : chaque bar / salle / théâtre affiche la soirée du jour choisi,
   son prix et le lien officiel pour réserver.
   --------------------------------------------------------------------- */
const capitalize = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function dayLabel(d) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((d - t) / 864e5);
  if (diff === 0) return 'ce soir';
  if (diff === 1) return 'demain soir';
  return `le ${fmtDay.format(d)}`;
}
const isMusicEvent = (e) => Boolean(e.style) || ['concert', 'festival', 'soiree'].includes(e.category);

let nightsMemo = { key: '', ev: null, pl: null, map: new Map() };
function nightsOn(day) {
  const key = String(day.getTime());
  if (nightsMemo.key === key && nightsMemo.ev === state.events && nightsMemo.pl === state.places) return nightsMemo.map;
  const start = day.getTime(), end = start + 864e5;
  const map = new Map();
  for (const e of state.events) {
    if (!isMusicEvent(e) || e.cancelled) continue;
    const s = +e.start, f = +(e.end || e.start);
    if (!(s < end && f >= start)) continue;
    if (f - s > 3 * 864e5) continue; // pas les expositions ou festivals de plusieurs semaines
    const p = placeForEvent(e);
    if (!p) continue;
    if (!map.has(p.id)) map.set(p.id, []);
    map.get(p.id).push(e);
  }
  map.forEach((list) => list.sort((a, b) => a.start - b.start));
  nightsMemo = { key, ev: state.events, pl: state.places, map };
  return map;
}

// Lien « officiel » : billetterie de l'événement > page officielle de l'événement > site du lieu
function nightLink(e, p) {
  const t = e && ticketUrl(e.ticketUrl);
  if (t) return { url: t, label: priceInfo(e.price).kind === 'free' ? '🎟 Réserver (gratuit)' : '🎟 Acheter mes billets', primary: true };
  if (e && priceInfo(e.price).kind === 'free' && e.url) return { url: safeUrl(e.url), label: '🎉 Gratuit — voir l\'événement', primary: false };
  if (e && e.url && safeUrl(e.url)) return { url: safeUrl(e.url), label: '🎟 Infos &amp; billets (page officielle)', primary: true };
  if (p.website) return { url: p.website, label: e ? '🎟 Réserver sur le site du lieu' : '🌐 Site officiel · programmation', primary: Boolean(e) };
  return null;
}

function nightSectionHtml(p) {
  const evs = nightsOn(state.pDay).get(p.id) || [];
  if (!evs.length) return `<section class="sheet-section"><h3>🎶 ${esc(capitalize(dayLabel(state.pDay)))}</h3><p class="help">Aucune soirée annoncée dans l'agenda ${esc(dayLabel(state.pDay))}.${p.website ? ' Consultez la programmation sur le site du lieu.' : ''}</p></section>`;
  return `<section class="sheet-section" aria-labelledby="night-h"><h3 id="night-h">🎶 ${esc(capitalize(dayLabel(state.pDay)))}</h3>
    ${evs.map((e) => { const l = nightLink(e, p); return `<div class="night night-sheet">
      <p class="night-title">${esc(fmtTime.format(e.start))}${e.style ? ` · ${esc(styleLabel(e.style))}` : ''}</p>
      <p class="night-name"><a href="#event/${encodeURIComponent(e.id)}">${esc(e.title)}</a></p>
      <ul class="badges">${li(priceBadge(e, { inSheet: true }))}${e.pmr?.companionFree === true ? li(companionBadge(true)) : ''}</ul>
      ${l ? `<a class="btn ${l.primary ? 'btn-ticket' : 'btn-ghost'} btn-block" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${l.label}<span class="sr-only"> (nouvel onglet)</span></a>` : ''}
    </div>`; }).join('')}</section>`;
}

function renderPlaces() {
  const box = $('#places-list');
  if (!box) return;
  if (state.placesStatus === 'loading' && !state.places.length) {
    box.innerHTML = '<div class="skeleton short"></div><div class="skeleton short"></div><div class="skeleton short"></div>';
    $('#places-count').textContent = 'Chargement des lieux…';
    return;
  }
  if (state.placesStatus === 'error' && !state.pFav) {
    box.innerHTML = `<div class="empty"><b aria-hidden="true">📡</b>Impossible de charger les lieux (OpenStreetMap).<br><button type="button" class="btn btn-ghost" id="places-retry">Réessayer</button></div>`;
    $('#places-count').textContent = '';
    $('#places-retry')?.addEventListener('click', () => loadPlaces(true));
    return;
  }
  const list = filteredPlaces();
  const shown = list.slice(0, 150);
  const ps = placeStyles(shown);
  const nights = nightsOn(state.pDay);
  setListHtml(box, list.length
    ? shown.map((p) => placeCard(p, ps.get(p.id), nights)).join('')
    : `<div class="empty"><b aria-hidden="true">🔍</b>Aucun lieu pour ces filtres.${state.pNight ? `<br>Aucune soirée annoncée dans l'agenda ${dayLabel(state.pDay)} : essayez un autre jour.` : ''}${state.pStyles.size ? '<br>Le style n\'est connu que pour une partie des lieux : essayez un autre style ou « Tous styles ».' : ''}</div>`);
  const acc = list.filter((p) => p.wheelchair === 'yes').length;
  const nightCount = list.filter((p) => nights.has(p.id)).length;
  $('#places-count').textContent = `${list.length} lieu${list.length > 1 ? 'x' : ''} · 🎶 ${nightCount} avec une soirée ${dayLabel(state.pDay)} · ${acc} déclaré${acc > 1 ? 's' : ''} accessible${acc > 1 ? 's' : ''} en fauteuil${list.length > shown.length ? ` · ${shown.length} affichés, affinez avec les filtres` : ''}`;
  if (state.pView === 'map') renderPlacesMap(list);
}

let placesLayer;
function renderPlacesMap(list) {
  if (typeof L === 'undefined') { ensureLeaflet().then((ok) => ok && renderPlacesMap()); return; }
  list ??= filteredPlaces();
  if (!state.placesMap) {
    state.placesMap = L.map('places-map').setView([47.4712, -0.5518], 14);
    tileLayer().addTo(state.placesMap);
  }
  placesLayer?.remove();
  placesLayer = L.layerGroup().addTo(state.placesMap);
  const pts = [];
  for (const p of list.slice(0, 400)) {
    const w = wheelOf(p), c = PCATS[p.pcat] || PCATS.salle;
    L.marker([p.lat, p.lon], { icon: pinIcon(c.emoji, `w-${p.wheelchair}`), title: `${p.title} — ${w.txt}`, alt: p.title })
      .bindPopup(`<strong>${esc(p.title)}</strong><br>${w.ico} ${w.txt}<br><a href="#place/${encodeURIComponent(p.id)}">Voir la fiche</a>`)
      .addTo(placesLayer);
    pts.push([p.lat, p.lon]);
  }
  setTimeout(() => { state.placesMap.invalidateSize(); if (pts.length) state.placesMap.fitBounds(pts, { padding: [30, 30], maxZoom: 16 }); }, 50);
}

function setPlacesView(v) {
  state.pView = v;
  $('#pview-list').setAttribute('aria-pressed', String(v === 'list'));
  $('#pview-map').setAttribute('aria-pressed', String(v === 'map'));
  $('#places-list').hidden = v !== 'list';
  $('#places-map').hidden = v !== 'map';
  if (v === 'map') renderPlacesMap();
}

function setSub(sub) {
  state.sub = sub;
  $('#sub-agenda').setAttribute('aria-pressed', String(sub === 'agenda'));
  $('#sub-places').setAttribute('aria-pressed', String(sub === 'places'));
  $('#agenda-view').hidden = sub !== 'agenda';
  $('#places-view').hidden = sub !== 'places';
  $('#panel-sorties').dataset.sub = sub; // masque les filtres propres à l'autre vue (data-only)
  updateMoreCount();
  if (sub === 'places' && state.placesStatus === 'idle') loadPlaces();
  if (sub === 'places' && state.pView === 'map') renderPlacesMap();
}

function placeSheet(p) {
  const c = PCATS[p.pcat] || PCATS.salle;
  const w = wheelOf(p);
  const wheelTri = p.wheelchair === 'yes' ? 'oui' : p.wheelchair === 'no' ? 'non' : 'averifier';
  const osmEdit = p.osmType ? `https://www.openstreetmap.org/edit?${p.osmType}=${p.osmId}` : '';
  return `
  <div class="sheet-hero" style="--g1:${c.g[0]};--g2:${c.g[1]}"><span aria-hidden="true">${c.emoji}</span></div>
  <div class="sheet-body">
    <p class="kicker">${c.emoji} ${esc(c.label)}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(p.title)}</h2>
    ${p.address ? `<p class="sheet-meta">📍 ${esc(p.address)}, ${esc(p.city)}</p>` : ''}
    ${p.hours ? `<p class="sheet-meta">🕒 ${esc(p.hours)}</p>` : ''}
    ${(() => { const st = placeStyles([p]).get(p.id); return st.styles.size
      ? `<p class="sheet-meta">🎵 ${esc([...st.styles].map(styleLabel).join(' · '))} <span class="help">(d'après : ${esc([...st.from].join(', '))})</span></p>` : ''; })()}
    <ul class="badges">${li(trustBadge(p))}</ul>

    ${actionsHtml(p)}

    <section class="sheet-section" aria-labelledby="place-h">
      <h3 id="place-h">♿ Fiche Vérité PMR</h3>
      <dl class="truth">
        <div class="truth-row"><dt>♿ Entrée en fauteuil</dt><dd>${wheelTri === 'averifier' && p.wheelchair === 'limited' ? `<span class="badge warn">⚠️ Partielle</span>` : triBadge(wheelTri)}</dd></div>
        <div class="truth-row"><dt>🚻 Toilettes PMR</dt><dd>${triBadge(p.wc)}</dd></div>
        <div class="truth-row"><dt>🏅 Niveau de confiance</dt><dd>${trustBadge(p, { inSheet: true })}</dd></div>
      </dl>
      ${p.wheelNote ? `<p class="help">📝 ${esc(p.wheelNote)}</p>` : ''}
      ${confirmHtml(p)}
      ${nightSectionHtml(p)}
      ${eventsAtPlaceHtml(p)}
      <p class="help">Source : OpenStreetMap (${esc(w.txt.toLowerCase())}). Une info fausse ?
        ${osmEdit ? `<a href="${esc(osmEdit)}" target="_blank" rel="noopener">Corrigez-la sur OpenStreetMap<span class="sr-only"> (nouvel onglet)</span></a> : elle profitera aussi à GPS PMR.` : ''}</p>
      ${p.website ? `<p><a class="btn btn-ghost btn-block" href="${esc(p.website)}" target="_blank" rel="noopener">🌐 Site du lieu<span class="sr-only"> (nouvel onglet)</span></a></p>` : ''}
    </section>
  </div>`;
}

/* =====================================================================
   10 ter. RESTAURANTS — accessibilité en fauteuil
   Deux sources ouvertes, fusionnées :
   1) Acceslibre (base nationale de l'accessibilité des ERP, ministère de la Transition écologique),
      lue via l'API tabulaire de data.gouv.fr : sans clé, CORS ouvert, toute la France, ~80 000 lieux
      de restauration. Détail : entrée, marches, rampe, largeur de porte, toilettes adaptées, parking PMR…
   2) OpenStreetMap (Overpass) : type de cuisine, horaires, téléphone, terrasse, options végé,
      et tag wheelchair=* pour les restaurants absents d'Acceslibre.
   ===================================================================== */
const ACCESLIBRE_DATASET = '60a528e8b656ce01b4c0c0a6';
const ACCESLIBRE_RID = '93ae96a7-1db7-4cb4-a9f1-6d778370b640'; // fichier CSV complet (mis à jour chaque jour)
const TABULAR_API = 'https://tabular-api.data.gouv.fr/api/resources/';
const RESTO_CACHE_HOURS = 12;
const RESTO_SNAPSHOTS = { angers: 'data/restos-angers.json' }; // OSM, affichage immédiat (centre-ville, 3 km)

const RTYPES = {
  restaurant: { label: 'Restaurant', plural: 'Restaurants', emoji: '🍽️', g: ['#e85d04', '#ff4fa0'] },
  rapide: { label: 'Restauration rapide', plural: 'Rapide', emoji: '🍔', g: ['#ff9f1c', '#e85d04'] },
  cafe: { label: 'Café · brasserie', plural: 'Cafés & brasseries', emoji: '☕', g: ['#6f4e37', '#c08552'] },
  the: { label: 'Salon de thé · glacier', plural: 'Salons de thé & glaciers', emoji: '🍦', g: ['#ff4fa0', '#b5179e'] },
};
const AL_TYPES = {
  'Restaurant': 'restaurant', 'Hôtel restaurant': 'restaurant', 'Restauration rapide': 'rapide',
  'Café, bar, brasserie': 'cafe', 'Salon de thé': 'the', 'Glacier': 'the',
};
const OSM_RTYPES = { restaurant: 'restaurant', fast_food: 'rapide', cafe: 'cafe', ice_cream: 'the' };

// Familles de cuisine : tag OSM cuisine=* et, à défaut, le nom du restaurant
const CUISINES = [
  { id: 'creperie', label: '🥞 Crêperie', re: /crepe|galette|creperie/ },
  { id: 'pizza', label: '🍕 Pizza & italien', re: /pizz|italian|italien|pasta|trattoria|pasta/ },
  { id: 'asiatique', label: '🥢 Asiatique', re: /asian|chinese|japanese|sushi|thai|vietnam|korean|ramen|noodle|wok|asiat|chinois|japonais|pho\b|bao\b|dim.?sum/ },
  { id: 'indien', label: '🍛 Indien', re: /indian|indien|pakistan|nepal|curry|tandoori/ },
  { id: 'burger', label: '🍔 Burger', re: /burger|american/ },
  { id: 'orient', label: '🥙 Kebab & Méditerranée', re: /kebab|turkish|lebanese|libanais|greek|grec|mediterr|oriental|moroccan|maroc|couscous|tacos|falafel/ },
  { id: 'francaise', label: '🥖 Française & régionale', re: /french|regional|francais|brasserie|bistro|bouchon|terroir|savoyard|gastronom/ },
  { id: 'monde', label: '🌍 Cuisines du monde', re: /mexican|african|africain|spanish|tapas|portugu|brazil|peruv|caribbean|antillais|ethiop|senegal|poke|hawai/ },
];
function cuisinesOf(text) {
  const t = norm(text);
  return t ? CUISINES.filter((c) => c.re.test(t)).map((c) => c.id) : [];
}

const RLEVEL = {
  ok: { cls: 'ok', ico: '♿', txt: 'Accessible en fauteuil', rank: 0 },
  partiel: { cls: 'warn', ico: '⚠️', txt: 'Accès partiel', rank: 1 },
  inconnu: { cls: 'info', ico: '❓', txt: 'Accès non renseigné', rank: 2 },
  non: { cls: 'no', ico: '❌', txt: 'Non accessible', rank: 3 },
};
// Une confirmation sur place par la communauté vaut « accessible »
const restoLevel = (r) => {
  if (state.avisSummary?.[r.id]?.entreeOk === false) return r.level === 'non' ? 'non' : 'partiel'; // jugée difficile sur place
  return trustOf(r) === 'communaute' && r.level !== 'non' ? 'ok' : r.level;
};

/* ---- Acceslibre → fiche accessibilité ---- */
const isTrue = (v) => v === true, isFalse = (v) => v === false;
const stepsTxt = (n) => (Number(n) > 0 ? `${n} marche${n > 1 ? 's' : ''}` : 'Marche(s)');

function alA11y(d) {
  const notes = [], warns = [];
  let entry = null; // 'oui' | 'partiel' | 'non' | null
  const ramp = d.entree_marches_rampe; // 'fixe' | 'amovible' | 'aucune' | null
  if (isTrue(d.entree_plain_pied)) { entry = 'oui'; notes.push('Entrée de plain-pied'); }
  else if (isTrue(d.entree_pmr)) { entry = 'oui'; notes.push('Entrée dédiée PMR'); }
  else if (isTrue(d.entree_ascenseur)) { entry = 'oui'; notes.push('Élévateur ou ascenseur à l\'entrée'); }
  else if (ramp === 'fixe') { entry = 'oui'; notes.push(`${stepsTxt(d.entree_marches)} avec rampe fixe`); }
  else if (ramp === 'amovible') {
    entry = isTrue(d.entree_dispositif_appel) ? 'oui' : 'partiel';
    notes.push(`${stepsTxt(d.entree_marches)} · rampe amovible à demander`);
  } else if (isFalse(d.entree_plain_pied)) {
    entry = isTrue(d.entree_aide_humaine) ? 'partiel' : 'non';
    notes.push(`${stepsTxt(d.entree_marches)} sans rampe${isTrue(d.entree_aide_humaine) ? ' · aide du personnel possible' : ''}`);
  }
  const width = Number(d.entree_largeur_mini) || null;
  if (width) {
    notes.push(`porte ${width} cm`);
    if (width < 77) { warns.push(`Passage étroit (${width} cm)`); if (entry === 'oui') entry = 'partiel'; }
  }
  if (d.entree_porte_type === 'automatique') notes.push('porte automatique');
  // Cheminement extérieur avec marches et sans rampe
  if (isFalse(d.cheminement_ext_plain_pied) && d.cheminement_ext_rampe !== 'fixe' && !isTrue(d.cheminement_ext_ascenseur)) {
    warns.push(`${stepsTxt(d.cheminement_ext_nombre_marches)} sur le cheminement extérieur`);
    if (entry === 'oui') entry = 'partiel';
  }
  // Intérieur : salle accessible sans marche ?
  let inside = null;
  if (isTrue(d.accueil_cheminement_plain_pied)) inside = 'oui';
  else if (isFalse(d.accueil_cheminement_plain_pied)) {
    inside = d.accueil_cheminement_rampe === 'fixe' || isTrue(d.accueil_cheminement_ascenseur) ? 'oui' : 'non';
    if (inside === 'non') { warns.push(`${stepsTxt(d.accueil_cheminement_nombre_marches)} à l'intérieur`); if (entry === 'oui') entry = 'partiel'; }
  }
  if (isTrue(d.accueil_retrecissement)) warns.push('Rétrécissement à l\'intérieur');
  const wc = isTrue(d.sanitaires_adaptes) ? 'oui' : isFalse(d.sanitaires_adaptes) ? 'non' : isFalse(d.sanitaires_presence) ? 'aucun' : null;
  const parking = isTrue(d.stationnement_pmr) || isTrue(d.stationnement_ext_pmr) ? 'oui'
    : isFalse(d.stationnement_pmr) || isFalse(d.stationnement_ext_pmr) ? 'non' : null;
  const labels = Array.isArray(d.labels) ? d.labels : [];
  // Type d'accès : plain-pied (y compris entrée PMR dédiée ou élévateur) | rampe-fixe | rampe-mobile | marches
  const access = isTrue(d.entree_plain_pied) || isTrue(d.entree_pmr) || isTrue(d.entree_ascenseur) ? 'plain-pied'
    : ramp === 'fixe' ? 'rampe-fixe' : ramp === 'amovible' ? 'rampe-mobile' : isFalse(d.entree_plain_pied) ? 'marches' : null;
  return {
    entry, inside, wc, parking, width, notes, warns, access,
    door: [d.entree_porte_type, d.entree_porte_manoeuvre].filter(Boolean).join(', '),
    call: isTrue(d.entree_dispositif_appel) ? true : isFalse(d.entree_dispositif_appel) ? false : null,
    help: isTrue(d.entree_aide_humaine),
    staff: d.accueil_personnels === 'formés', hearing: isTrue(d.accueil_equipements_malentendants_presence),
    transport: isTrue(d.transport_station_presence), th: labels.includes('th'),
  };
}

const LEVEL_OF_ENTRY = { oui: 'ok', partiel: 'partiel', non: 'non' };
function mapAcceslibre(d) {
  const a = alA11y(d);
  return {
    id: `resto-al-${d.id}`, kind: 'resto', source: 'acceslibre', alId: d.id,
    title: String(d.name || '').trim(), lat: +d.latitude, lon: +d.longitude,
    rtype: AL_TYPES[d.activite] || 'restaurant', activite: d.activite,
    address: [d.numero, d.voie].filter(Boolean).join(' '), city: d.commune || state.city,
    website: safeUrl(d.site_internet || ''), alUrl: safeUrl(d.web_url || ''),
    cuisines: cuisinesOf(d.name), a11y: a,
    vegan: /vegan|v[eé]g[eé]talien/i.test(d.name || ''), veg: /vegan|v[eé]g[eé]ta/i.test(d.name || ''), level: LEVEL_OF_ENTRY[a.entry] || 'inconnu',
    seedConfirmations: 0,
  };
}

/* ---- OpenStreetMap → restaurant ---- */
const OSM_LEVEL = { yes: 'ok', designated: 'ok', limited: 'partiel', no: 'non' };
function mapOsmResto(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
  const diet = (k) => ['yes', 'only'].includes(t[`diet:${k}`]);
  return {
    id: `resto-osm-${el.type}-${el.id}`, kind: 'resto', source: 'osm', osmType: el.type, osmId: el.id,
    title: String(t.name || '').trim(), lat, lon,
    rtype: OSM_RTYPES[t.amenity] || 'restaurant',
    address: [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), city: t['addr:city'] || state.city,
    website: safeUrl(t.website || t['contact:website'] || ''),
    phone: String(t.phone || t['contact:phone'] || '').split(';')[0].trim(),
    hours: t.opening_hours || '',
    cuisines: [...new Set([...cuisinesOf(String(t.cuisine || '').replace(/[;_]/g, ' ')), ...cuisinesOf(t.name)])],
    cuisineTxt: String(t.cuisine || '').replace(/_/g, ' ').replace(/;/g, ', '),
    veg: diet('vegetarian') || diet('vegan') || /vegetarian|vegan/.test(t.cuisine || ''),
    vegan: diet('vegan') || /vegan/.test(t.cuisine || '') || /vegan|v[eé]g[eé]talien/i.test(t.name || ''), terrace: t.outdoor_seating === 'yes', takeaway: ['yes', 'only'].includes(t.takeaway),
    reservation: OSM_RESERVATION[t.reservation] || '',
    osmWheel: t.wheelchair || '', osmTs: el.timestamp ? String(el.timestamp).slice(0, 10) : null,
    osmWc: ['yes', 'designated'].includes(t['toilets:wheelchair']) ? true : t['toilets:wheelchair'] === 'no' ? false : null,
    osmTerrace: t.outdoor_seating === 'yes' ? true : t.outdoor_seating === 'no' ? false : null,
    wheelNote: t['wheelchair:description:fr'] || t['wheelchair:description'] || '',
    level: OSM_LEVEL[t.wheelchair] || 'inconnu',
    a11y: { wc: ['yes', 'designated'].includes(t['toilets:wheelchair']) ? 'oui' : t['toilets:wheelchair'] === 'no' ? 'non' : null, notes: [], warns: [] },
    seedConfirmations: 0,
  };
}

// Fusion : même nom (≥ 4 lettres) à moins de 80 m, ou presque même position (< 12 m) avec un nom proche
function mergeRestos(al, osm) {
  const out = al.map((r) => ({ ...r }));
  const used = new Set();
  for (const o of osm) {
    const on = norm(o.title);
    let best = null;
    for (let i = 0; i < out.length; i++) {
      if (used.has(i)) continue;
      const a = out[i], an = norm(a.title);
      const d = metres(a, o);
      if (d > 80) continue;
      const nameHit = on.length > 3 && an.length > 3 && (an.includes(on) || on.includes(an));
      const firstWord = on.split(' ')[0];
      if (nameHit || (d < 12 && firstWord.length > 3 && an.includes(firstWord))) {
        if (!best || d < best.d) best = { i, d };
      }
    }
    if (!best) { out.push(o); continue; }
    used.add(best.i);
    const a = out[best.i];
    out[best.i] = {
      ...a, source: 'mix', osmType: o.osmType, osmId: o.osmId,
      website: a.website || o.website, phone: o.phone, hours: o.hours, cuisineTxt: o.cuisineTxt,
      cuisines: [...new Set([...o.cuisines, ...a.cuisines])], veg: o.veg || a.veg, vegan: o.vegan || a.vegan,
      terrace: o.terrace, takeaway: o.takeaway, osmWheel: o.osmWheel, wheelNote: o.wheelNote,
      osmTs: o.osmTs, osmWc: o.osmWc, reservation: o.reservation, osmTerrace: o.osmTerrace, osmSnap: o.osmSnap,
      level: a.level === 'inconnu' ? o.level : a.level,
      a11y: { ...a.a11y, wc: a.a11y.wc ?? o.a11y.wc },
    };
  }
  return out;
}

/* ---- Téléchargement ---- */
async function fetchJson(url, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return await res.json();
  } finally { clearTimeout(timer); }
}

// L'identifiant du fichier peut changer si data.gouv.fr le remplace : on retrouve alors le CSV le plus complet.
async function acceslibreRid(refresh = false) {
  if (!refresh) return ls.get('rs:alRid', ACCESLIBRE_RID);
  try {
    const ds = await fetchJson(`https://www.data.gouv.fr/api/1/datasets/${ACCESLIBRE_DATASET}/`);
    const csv = (ds.resources || []).filter((r) => /csv/i.test(r.format || r.mime || ''))
      .sort((a, b) => (b.filesize || 0) - (a.filesize || 0))[0];
    if (csv?.id) { ls.set('rs:alRid', csv.id); return csv.id; }
  } catch { /* garde l'identifiant connu */ }
  return ACCESLIBRE_RID;
}

async function acceslibreExportDate() {
  const c = ls.get('rs:alDate', null);
  if (c && Date.now() - c.t < 6 * 3600e3) return c.d;
  try {
    const rid = await acceslibreRid();
    const ds = await fetchJson(`https://www.data.gouv.fr/api/1/datasets/${ACCESLIBRE_DATASET}/`, 8000);
    const d = (ds.resources || []).find((r) => r.id === rid)?.last_modified?.slice(0, 10) || null;
    if (d) ls.set('rs:alDate', { t: Date.now(), d });
    return d;
  } catch { return c?.d || null; }
}

const AL_COLUMNS = ['id', 'name', 'activite', 'numero', 'voie', 'commune', 'latitude', 'longitude', 'site_internet', 'web_url',
  'cheminement_ext_plain_pied', 'cheminement_ext_rampe', 'cheminement_ext_ascenseur', 'cheminement_ext_nombre_marches',
  'entree_plain_pied', 'entree_marches', 'entree_marches_rampe', 'entree_ascenseur', 'entree_pmr', 'entree_largeur_mini',
  'entree_porte_type', 'entree_porte_manoeuvre', 'entree_dispositif_appel', 'entree_aide_humaine',
  'accueil_cheminement_plain_pied', 'accueil_cheminement_rampe', 'accueil_cheminement_ascenseur', 'accueil_cheminement_nombre_marches',
  'accueil_retrecissement', 'accueil_personnels', 'accueil_equipements_malentendants_presence',
  'sanitaires_presence', 'sanitaires_adaptes', 'stationnement_pmr', 'stationnement_ext_pmr', 'transport_station_presence', 'labels'].join(',');

async function fetchAcceslibre(center, km) {
  const dLat = km / 110.54, dLon = km / (111.32 * Math.cos(center.lat * Math.PI / 180));
  const box = {
    latitude__greater: (center.lat - dLat).toFixed(5), latitude__less: (center.lat + dLat).toFixed(5),
    longitude__greater: (center.lon - dLon).toFixed(5), longitude__less: (center.lon + dLon).toFixed(5),
  };
  // « Café, bar, brasserie » contient une virgule : requête séparée (la virgule sépare les valeurs de __in)
  const filters = [
    { activite__in: 'Restaurant,Restauration rapide,Hôtel restaurant,Salon de thé,Glacier' },
    { activite__exact: 'Café, bar, brasserie' },
  ];
  const run = async (rid) => {
    const rows = [];
    await Promise.all(filters.map(async (f) => {
      let url = `${TABULAR_API}${rid}/data/?${new URLSearchParams({ ...f, ...box, page_size: '200', columns: AL_COLUMNS })}`;
      for (let page = 0; url && page < 8; page++) { // 1 600 lieux au plus par type
        const j = await fetchJson(url);
        rows.push(...(j.data || []));
        url = j.links?.next || null;
      }
    }));
    return rows;
  };
  let rows;
  try { rows = await run(await acceslibreRid()); }
  catch (err) {
    if (err.status !== 404 && err.status !== 400) throw err;
    rows = await run(await acceslibreRid(true)); // fichier remplacé : on retrouve le nouveau
  }
  return rows.map(mapAcceslibre)
    .filter((r) => r.title && Number.isFinite(r.lat) && Number.isFinite(r.lon) && metres(center, r) <= km * 1000);
}

function restosQuery(center, km) {
  return `[out:json][timeout:25];
nwr["amenity"~"^(restaurant|fast_food|cafe|ice_cream)$"]["name"](around:${Math.round(km * 1000)},${center.lat.toFixed(5)},${center.lon.toFixed(5)});
out center meta;`; // meta : date de dernière modification de chaque fiche OSM
}
async function fetchOsmRestos(center, km) {
  const json = await overpassFetch(restosQuery(center, km), 35000);
  return osmRestosFrom(json.elements || []);
}
function osmRestosFrom(elements) {
  const seen = new Set();
  return elements.map(mapOsmResto)
    .filter((r) => r.title && Number.isFinite(r.lat) && !seen.has(r.id) && seen.add(r.id));
}
async function loadRestoSnapshot(city, center, km) {
  const url = RESTO_SNAPSHOTS[norm(city)];
  if (!url) return [];
  try {
    const snap = await fetchJson(url);
    const T = { n: 'node', w: 'way', r: 'relation' };
    // rows : [type, id, amenity, nom, lat, lon, {tags utiles}]
    // rows : [type, id, amenity, nom, lat, lon, {tags utiles, _ts = date de dernière modification OSM}]
    const els = (snap.rows || []).map(([t, id, amenity, name, lat, lon, tags]) => ({ type: T[t] || 'node', id, lat, lon, timestamp: tags?._ts, tags: { ...tags, amenity, name } }));
    return osmRestosFrom(els).filter((r) => metres(center, r) <= km * 1000).map((r) => ({ ...r, osmSnap: snap.generated }));
  } catch { return []; }
}

/* ---- Chargement : affichage immédiat (cache / instantané), puis Acceslibre (rapide) et OSM (plus lent) ---- */
let restoRun = 0;
async function loadRestos(force = false) {
  const run = ++restoRun;
  const km = state.rRadius;
  state.restosStatus = 'loading';
  state.restosFull = 'loading'; // « ok » seulement quand acceslibre et OSM ont répondu (liens partagés vers une fiche)
  state.restosSrc = { al: 'loading', osm: 'loading' };
  renderRestos();
  const center = state.rCenter || await cityCenter(state.city);
  if (run !== restoRun) return;
  if (!center) { state.restosStatus = 'error'; state.restosFull = 'ok'; state.restosErr = 'Ville introuvable'; renderRestos(); return; }
  state.rOrigin = center;
  acceslibreExportDate().then((d) => { state.alDate = d; });
  // restos2 : format avec type d'accès et dates de source (le cache v1 n'a pas ces champs)
  const key = `restos2:${center.lat.toFixed(3)},${center.lon.toFixed(3)}:${km}`;
  const cached = await IDB.get(key).catch(() => null);
  if (run !== restoRun) return;
  if (!force && cached && Date.now() - cached.t < RESTO_CACHE_HOURS * 3600e3) {
    state.restos = cached.items; state.restosStatus = 'ok'; state.restosFull = 'ok'; state.restosSrc = cached.src; renderRestos(); return;
  }
  // [Hors ligne] l'instantané de la ville sert aussi en mode « ma position » (filtré par distance) : sans réseau,
  // on a quand même les lieux connus autour de soi au lieu d'une liste vide.
  let al = [], osm = await loadRestoSnapshot(state.city, center, km);
  if (run !== restoRun) return;
  const show = () => {
    if (run !== restoRun) return;
    state.restos = mergeRestos(al, osm);
    if (!state.restos.length && cached?.items?.length) state.restos = cached.items; // hors ligne : ancienne liste
    state.restosStatus = state.restos.length || (state.restosSrc.al !== 'loading' && state.restosSrc.osm !== 'loading') ? 'ok' : 'loading';
    renderRestos();
    urgentInterim(); // mode « Autour de moi » : annonce le plus proche sans attendre la source la plus lente
  };
  if (osm.length || cached?.items?.length) show();
  await Promise.allSettled([
    fetchAcceslibre(center, km).then((r) => { al = r; state.restosSrc.al = 'ok'; })
      .catch((e) => { console.warn('[Acceslibre]', e); state.restosSrc.al = 'error'; }).finally(show),
    fetchOsmRestos(center, km).then((r) => { if (r.length) osm = r; state.restosSrc.osm = 'ok'; })
      .catch((e) => { console.warn('[Overpass restos]', e); state.restosSrc.osm = osm.length ? 'snapshot' : 'error'; }).finally(show),
  ]);
  if (run !== restoRun) return;
  state.restosFull = 'ok';
  if (!state.restos.length && state.restosSrc.al === 'error' && state.restosSrc.osm === 'error') state.restosStatus = 'error';
  else if (state.restosSrc.al === 'ok' || state.restosSrc.osm === 'ok') {
    IDB.set(key, { t: Date.now(), items: state.restos, src: { ...state.restosSrc } }).catch(() => {});
  }
  renderRestos();
}

/* ---- Filtres, tri, rendu ---- */
function restoDistance(r) { return state.rOrigin ? metres(state.rOrigin, r) : 0; }
const validPhone = (p) => (p && /^[+\d][\d\s.()-]{5,}$/.test(p) ? p : '');
const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);

function filteredRestos() {
  const f = state.rFlags;
  let list = f.has('fav') ? Object.values(Favs.all()).filter((x) => kindOf(x) === 'resto') : state.restos;
  if (state.rType !== 'all') list = list.filter((r) => r.rtype === state.rType);
  if (state.rLevel === 'ok') list = list.filter((r) => restoLevel(r) === 'ok');
  if (state.rLevel === 'partiel') list = list.filter((r) => ['ok', 'partiel'].includes(restoLevel(r)));
  if (f.has('wc')) list = list.filter((r) => r.a11y?.wc === 'oui');
  if (f.has('parking')) list = list.filter((r) => r.a11y?.parking === 'oui');
  if (f.has('verified')) list = list.filter((r) => r.source !== 'osm' || trustOf(r) === 'communaute');
  if (f.has('terrace')) list = list.filter((r) => r.terrace);
  if (f.has('veg')) list = list.filter((r) => r.veg || r.vegan);
  if (f.has('vegan')) list = list.filter((r) => r.vegan);
  if (f.has('calm')) list = list.filter((r) => state.avisSummary?.[r.id]?.ambiance === 'calme');
  if (f.has('tablepmr')) list = list.filter((r) => state.avisSummary?.[r.id]?.tablePmr === true);
  // Critères PMR fins
  if (state.rAccess !== 'all' || f.has('door80') || f.has('wcdoor80') || f.has('table70') || f.has('terrace0')) {
    list = list.filter((r) => {
      const p = pmrOf(r);
      if (state.rAccess !== 'all' && p.entree.value !== state.rAccess) return false;
      if (f.has('door80') && !(p.porteEntreeCm.value >= 80)) return false;
      if (f.has('wcdoor80') && !(p.porteWcCm.value >= 80)) return false;
      if (f.has('table70') && !(p.sousTableCm.value >= 70)) return false;
      if (f.has('terrace0') && p.terrasseSansRessaut.value !== true) return false;
      return true;
    });
  }
  if (state.rCuisine !== 'all') list = list.filter((r) => r.cuisines?.includes(state.rCuisine));
  const q = norm(state.rQuery);
  if (q) list = list.filter((r) => norm(`${r.title} ${r.cuisineTxt || ''} ${r.address || ''}`).includes(q));
  const dist = new Map(list.map((r) => [r.id, restoDistance(r)]));
  const rank = (r) => RLEVEL[restoLevel(r)].rank;
  return [...list].sort(state.rSort === 'dist'
    ? (a, b) => dist.get(a.id) - dist.get(b.id)
    : (a, b) => rank(a) - rank(b) || (b.a11y?.wc === 'oui') - (a.a11y?.wc === 'oui') || dist.get(a.id) - dist.get(b.id));
}

/* ---- Critères PMR fins : valeur + origine (avis terrain > acceslibre > OSM) ---- */
const communityPmr = (id) => state.avisSummary?.[id] || {}; // rempli par les avis « J'ai testé sur place »
function pmrOf(r) {
  const a = r.a11y || {}, c = communityPmr(r.id);
  const pick = (comm, al, osm) => (comm != null ? { value: comm, src: 'communaute' }
    : al != null ? { value: al, src: 'acceslibre' } : osm != null ? { value: osm, src: 'osm' } : { value: null, src: null });
  const alOnly = r.source === 'osm' ? null : undefined; // fiche sans acceslibre : pas de valeur acceslibre
  const wcAl = alOnly === null ? null : a.wc === 'oui' ? true : a.wc === 'non' || a.wc === 'aucun' ? false : null;
  return {
    entree: pick(c.entree, alOnly === null ? null : a.access ?? null, null),
    sonnette: pick(c.sonnette, alOnly === null ? null : a.call ?? null, null),
    porteEntreeCm: pick(c.porteEntreeCm, alOnly === null ? null : a.width ?? null, null),
    wcSansAide: pick(c.wcSansAide, null, null), // « WC accessible sans aide ? » : question distincte de « WC adapté »
    wcAdapte: pick(null, wcAl, r.osmWc ?? (r.source === 'osm' && a.wc === 'oui' ? true : null)),
    entreeTestee: pick(c.entreeOk, null, null),
    circulation: pick(c.circulation, null, null),
    porteWcCm: pick(c.porteWcCm, null, null),
    sousTableCm: pick(c.sousTableCm, null, null),
    terrasse: pick(null, null, r.osmTerrace ?? (r.terrace ? true : null)),
    terrasseSansRessaut: pick(c.terrasseSansRessaut, null, null),
    parkingPmr: pick(null, alOnly === null ? null : a.parking === 'oui' ? true : a.parking === 'non' ? false : null, null),
  };
}
const ACCESS_TXT = { 'plain-pied': 'De plain-pied', 'rampe-fixe': 'Rampe fixe', 'rampe-mobile': 'Rampe mobile', marches: 'Marche(s) sans rampe' };
const SRC = {
  acceslibre: { ico: '🏛', txt: 'acceslibre', cls: 'src-al' },
  osm: { ico: '🗺', txt: 'OSM', cls: 'src-osm' },
  communaute: { ico: '✅', txt: 'Communauté', cls: 'src-com' },
};
const srcTag = (src) => (src ? `<span class="src-tag ${SRC[src].cls}" title="Source : ${SRC[src].txt}"><span aria-hidden="true">${SRC[src].ico}</span> ${SRC[src].txt}</span>` : '');
const frDate = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// Sources présentes sur une fiche, avec leur date
function restoSources(r) {
  const out = [];
  if (r.source !== 'osm') out.push({ src: 'acceslibre', date: state.alDate, note: 'base nationale officielle', dateTxt: state.alDate ? `export du ${frDate(state.alDate)}` : 'export quotidien', url: r.alUrl });
  if (r.source !== 'acceslibre') {
    out.push({ src: 'osm', date: r.osmTs, note: 'données collaboratives indicatives',
      dateTxt: r.osmTs ? `modifié le ${frDate(r.osmTs)}` : r.osmSnap ? `copie du ${frDate(r.osmSnap)}` : '',
      url: r.osmType ? `https://www.openstreetmap.org/${r.osmType}/${r.osmId}` : '' });
  }
  const n = confirmCount(r), last = lastVerifiedOf(r);
  if (n) out.push({ src: 'communaute', date: last, note: `${n} test${n > 1 ? 's' : ''} sur place`, dateTxt: last ? `dernier ${agoText(last)}` : '' });
  return out;
}
const sourceBadges = (r) => restoSources(r).map((x) => `<span class="badge src ${SRC[x.src].cls}"><span aria-hidden="true">${SRC[x.src].ico}</span> ${SRC[x.src].txt}</span>`).join('');

function restoEntryLine(r) {
  const a = r.a11y || {};
  const parts = [...(a.notes || [])];
  if (!parts.length && r.source !== 'acceslibre') {
    if (r.osmWheel === 'yes' || r.osmWheel === 'designated') parts.push('Accès fauteuil indiqué sur OpenStreetMap');
    if (r.osmWheel === 'limited') parts.push('Accès partiel indiqué sur OpenStreetMap');
    if (r.osmWheel === 'no') parts.push('Non accessible d\'après OpenStreetMap');
  }
  return parts.join(' · ');
}

function restoBadges(r, { inSheet = false } = {}) {
  const lv = RLEVEL[restoLevel(r)];
  const a = r.a11y || {};
  const b = [`<span class="badge ${lv.cls}"><span aria-hidden="true">${lv.ico}</span> ${lv.txt}</span>`];
  if (a.wc === 'oui') b.push('<span class="badge ok"><span aria-hidden="true">🚻</span> WC adapté</span>');
  if (a.parking === 'oui') b.push('<span class="badge ok"><span aria-hidden="true">🅿️</span> Parking PMR</span>');
  if (a.th) b.push('<span class="badge trust-community"><span aria-hidden="true">🏷</span> Tourisme &amp; Handicap</span>');
  if (r.terrace) b.push('<span class="badge info"><span aria-hidden="true">🌤</span> Terrasse</span>');
  if (r.vegan) b.push('<span class="badge info"><span aria-hidden="true">🥦</span> Végétalien</span>');
  else if (r.veg) b.push('<span class="badge info"><span aria-hidden="true">🌱</span> Végétarien</span>');
  if (trustOf(r) === 'communaute') b.push(freshnessBadge(r));
  if (state.avisSummary?.[r.id]?.ambiance === 'calme') b.push('<span class="badge ok"><span aria-hidden="true">🤫</span> Calme</span>');
  if (state.avisSummary?.[r.id]?.tablePmr === true) b.push('<span class="badge ok"><span aria-hidden="true">♿</span> Table PMR réservable</span>');
  if (state.avisSummary?.[r.id]?.entreeOk === false) b.push('<span class="badge warn"><span aria-hidden="true">⚠️</span> Entrée jugée difficile sur place</span>');
  restoSources(r).forEach((x) => { if (x.src !== 'communaute') b.push(`<span class="badge src ${SRC[x.src].cls}"><span aria-hidden="true">${SRC[x.src].ico}</span> ${SRC[x.src].txt}</span>`); });
  if (inSheet && r.source === 'osm' && trustOf(r) !== 'communaute') b.push('<span class="badge warn"><span aria-hidden="true">❓</span> Indicatif, pas encore vérifié</span>');
  return b.map(li).join('');
}

function restoCard(r) {
  const t = RTYPES[r.rtype] || RTYPES.restaurant;
  const d = restoDistance(r);
  const cuis = (r.cuisines || []).map((id) => CUISINES.find((c) => c.id === id)?.label).filter(Boolean)[0];
  const entry = restoEntryLine(r);
  const warns = r.a11y?.warns || [];
  const phone = validPhone(r.phone);
  return `
  <div class="place-wrap${phone ? ' has-actions' : ''}">
  <a class="card card-place" href="#resto/${encodeURIComponent(r.id)}">
    <div class="place-ico" style="--g1:${t.g[0]};--g2:${t.g[1]}" aria-hidden="true">${t.emoji}</div>
    <div class="card-body">
      <p class="card-cat">${esc(t.label)}${cuis ? ` · ${esc(cuis.replace(/^\S+\s/, ''))}` : ''}${d && !state.rCenter ? ` · ${fmtDist(d)}` : ''}${Favs.has(r.id) ? ' · ⭐' : ''}</p>
      ${d && state.rCenter ? `<p class="card-eta">🧭 <strong>${esc(etaText(d))}</strong> · ${fmtDist(d)} à vol d'oiseau</p>` : ''}
      <h2 class="card-title">${esc(r.title)}</h2>
      ${r.address ? `<p class="card-meta">📍 ${esc(r.address)}</p>` : ''}
      ${entry ? `<p class="card-meta resto-entry">♿ ${esc(capitalize(entry))}</p>` : ''}
      ${warns.length ? `<p class="card-meta resto-warn">⚠️ ${esc(warns.join(' · '))}</p>` : ''}
      <ul class="badges" aria-label="Accessibilité">${restoBadges(r)}</ul>
    </div>
  </a>
  ${phone ? `<div class="place-actions">
    <a class="btn btn-ghost btn-block" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">📞 Appeler<span class="sr-only"> ${esc(r.title)}</span> · ${esc(phone)}</a>
  </div>` : ''}
  </div>`;
}

function restoSourcesLine() {
  const s = state.restosSrc || {};
  const t = { loading: '⏳', ok: '✓', error: '✗ indisponible', snapshot: '✓ (copie locale)' };
  return `acceslibre ${t[s.al] || ''} · OpenStreetMap ${t[s.osm] || ''}`;
}

function renderRestos() {
  const box = $('#restos-list');
  if (!box) return;
  const where = state.rCenter ? 'ma position' : state.city;
  $('#restos-where').textContent = where;
  $('#restos-src').textContent = `Sources : ${restoSourcesLine()}`;
  if (state.restosStatus === 'loading' && !state.restos.length && !state.rFlags.has('fav')) {
    box.innerHTML = '<div class="skeleton short"></div><div class="skeleton short"></div><div class="skeleton short"></div>';
    $('#restos-count').textContent = 'Recherche des restaurants et de leur accessibilité…';
    return;
  }
  if (state.restosStatus === 'error' && !state.rFlags.has('fav')) {
    box.innerHTML = `<div class="empty"><b aria-hidden="true">📡</b>Impossible de charger les restaurants${state.restosErr ? ` (${esc(state.restosErr)})` : ''}.<br><button type="button" class="btn btn-ghost" id="restos-retry">Réessayer</button></div>`;
    $('#restos-count').textContent = '';
    $('#restos-retry')?.addEventListener('click', () => loadRestos(true).then(() => urgentReport(false)));
    return;
  }
  fillCuisineSelect();
  const list = filteredRestos();
  const shown = list.slice(0, 120);
  box.innerHTML = list.length ? shown.map(restoCard).join('')
    : `<div class="empty"><b aria-hidden="true">🔍</b>Aucun restaurant pour ces filtres.${state.rRadius < 5 ? '<br>Essayez un rayon plus grand.' : ''}</div>`;
  const ok = list.filter((r) => restoLevel(r) === 'ok').length;
  const wc = list.filter((r) => r.a11y?.wc === 'oui').length;
  $('#restos-count').textContent = `${list.length} restaurant${list.length > 1 ? 's' : ''} · ♿ ${ok} accessible${ok > 1 ? 's' : ''} · 🚻 ${wc} avec WC adapté${list.length > shown.length ? ` · ${shown.length} affichés, affinez avec les filtres` : ''}`;
  if (state.rView === 'map') renderRestosMap(list);
}

// Liste des cuisines : seulement celles présentes autour de la ville choisie
function fillCuisineSelect() {
  const sel = $('#r-cuisine');
  if (!sel) return;
  const n = new Map();
  state.restos.forEach((r) => (r.cuisines || []).forEach((c) => n.set(c, (n.get(c) || 0) + 1)));
  const sig = [...n.entries()].map((e) => e.join(':')).join('|');
  if (sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  sel.innerHTML = `<option value="all">Toutes cuisines</option>${CUISINES.filter((c) => n.has(c.id) || c.id === state.rCuisine)
    .map((c) => `<option value="${c.id}">${c.label} (${n.get(c.id) || 0})</option>`).join('')}`;
  sel.value = state.rCuisine;
}

let restosLayer;
function renderRestosMap(list) {
  if (typeof L === 'undefined') { ensureLeaflet().then((ok) => ok && renderRestosMap()); return; }
  list ??= filteredRestos();
  const o = state.rOrigin || { lat: 47.4712, lon: -0.5518 };
  if (!state.restosMap) {
    state.restosMap = L.map('restos-map').setView([o.lat, o.lon], 15);
    tileLayer().addTo(state.restosMap);
  }
  restosLayer?.remove();
  restosLayer = L.layerGroup().addTo(state.restosMap);
  const pts = [];
  const cls = { ok: 'w-yes', partiel: 'w-limited', non: 'w-no', inconnu: 'w-unknown' };
  for (const r of list.slice(0, 400)) {
    const lv = restoLevel(r), t = RTYPES[r.rtype] || RTYPES.restaurant;
    L.marker([r.lat, r.lon], { icon: pinIcon(t.emoji, cls[lv]), title: `${r.title} — ${RLEVEL[lv].txt}`, alt: r.title })
      .bindPopup(`<strong>${esc(r.title)}</strong><br>${RLEVEL[lv].ico} ${RLEVEL[lv].txt}${r.a11y?.wc === 'oui' ? '<br>🚻 WC adapté' : ''}<br><a href="#resto/${encodeURIComponent(r.id)}">Voir la fiche</a>`)
      .addTo(restosLayer);
    pts.push([r.lat, r.lon]);
  }
  if (state.rCenter) L.circleMarker([o.lat, o.lon], { radius: 8, color: '#2b7fff', fillOpacity: 0.8 }).bindTooltip('Vous êtes ici').addTo(restosLayer);
  setTimeout(() => { state.restosMap.invalidateSize(); if (pts.length) state.restosMap.fitBounds(pts, { padding: [30, 30], maxZoom: 17 }); }, 50);
}

function setRestosView(v) {
  state.rView = v;
  $('#rview-list').setAttribute('aria-pressed', String(v === 'list'));
  $('#rview-map').setAttribute('aria-pressed', String(v === 'map'));
  $('#restos-list').hidden = v !== 'list';
  $('#restos-map').hidden = v !== 'map';
  if (v === 'map') renderRestosMap();
}

/* ---- Temps de roulage estimé selon le fauteuil (distance à vol d'oiseau × 1,3 pour les détours) ---- */
const ROLL_KMH = { all: 4, manuel: 4, assist: 7, elec: 6 };
const ROLL_LABEL = { all: 'en fauteuil', manuel: 'en fauteuil manuel', assist: 'en 3e roue', elec: 'en fauteuil électrique' };
function rollMinutes(m) { return Math.max(1, Math.round((m * 1.3) / (ROLL_KMH[state.equip] * 1000 / 60))); }
function etaText(m) {
  const min = rollMinutes(m);
  return `~${min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`} ${ROLL_LABEL[state.equip] || 'en fauteuil'}`;
}

/* ---- Mode « Autour de moi » en 1 clic ---- */
let urgentPrev = null; // filtres d'avant, restaurés à la sortie du mode
let urgentLocating = false; // [Robustesse] une seule recherche de position à la fois (double appui, double-tap VoiceOver)
let urgentMsgTimer = null;
const URGENT_HELP = '♿ Accessible + 🚻 WC adapté, du plus proche au plus loin';
const URGENT_REFRESH_MS = 2 * 60e3; // au retour dans l'appli, position rafraîchie si elle date de plus de 2 min
const URGENT_MOVE_M = 150;          // … et liste recalculée si on a bougé de plus de 150 m
function syncRestoFilterUi() {
  $$('.chip[data-rlevel]').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.rlevel === state.rLevel)));
  $$('.chip[data-rflag]').forEach((c) => c.setAttribute('aria-pressed', String(state.rFlags.has(c.dataset.rflag))));
  $('#r-sort').value = state.rSort;
  $('#r-radius').value = String(state.rRadius);
  $('#r-near').setAttribute('aria-pressed', String(Boolean(state.rCenter)));
  updateDock();
}
// [Accessibilité] la zone d'état reste toujours présente (jamais « hidden ») : VoiceOver/TalkBack n'annoncent pas
// un message qui apparaît en même temps que sa zone. On la vide puis on la remplit un instant après pour forcer l'annonce.
// Le libellé du bouton ne change plus (l'état actif est déjà annoncé par aria-pressed) : seule la ligne d'aide change.
function setUrgentUi(on, msg = '', { fallback = false } = {}) {
  const btn = $('#r-urgent');
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-busy', String(urgentLocating));
  $('#r-urgent-help').textContent = urgentLocating ? '📍 Recherche de votre position…'
    : on ? 'Mode actif · appuyez pour quitter et retrouver vos filtres' : URGENT_HELP;
  const st = $('#r-urgent-status');
  clearTimeout(urgentMsgTimer);
  st.textContent = '';
  if (msg) urgentMsgTimer = setTimeout(() => { st.textContent = msg; }, 60);
  const fb = $('#r-urgent-city');
  if (fb) {
    fb.hidden = !fallback;
    if (fallback) fb.textContent = `🏙️ Chercher autour du centre de ${state.city} à la place`;
  }
}
function urgentDeniedText() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return '⚠️ Position refusée. Sur iPhone : Réglages › Confidentialité et sécurité › Service de localisation › Sites web Safari › « Lorsque l\'app est active ». Puis réappuyez sur le bouton.';
  if (/Android/.test(navigator.userAgent)) return '⚠️ Position refusée. Dans Chrome : touchez l\'icône à gauche de l\'adresse › Autorisations › Position › Autoriser, puis réappuyez sur le bouton.';
  return '⚠️ Position refusée : autorisez la localisation pour ce site dans les réglages du navigateur, puis réappuyez sur le bouton.';
}
// Position : d'abord précise (GPS), puis approximative (Wi-Fi / antennes, position récente acceptée) si le GPS ne répond pas
// (parking souterrain, intérieur d'un bâtiment, mode économie d'énergie).
function locateForUrgent() {
  return new Promise((resolve, reject) => {
    const geo = navigator.geolocation;
    geo.getCurrentPosition(resolve, (err) => {
      if (err.code === 1) return reject(err);
      geo.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 8000, maximumAge: 10 * 60e3 });
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
}
function enterUrgent(center, accuracy) {
  if (!state.rUrgent) urgentPrev = { rLevel: state.rLevel, rFlags: [...state.rFlags], rSort: state.rSort, rCenter: state.rCenter, rRadius: state.rRadius };
  state.rUrgent = true;
  state.rCenter = center; // null = centre de la ville (repli sans position)
  state.rAccuracy = center ? accuracy : null;
  state.rUrgentAt = Date.now();
  state.rLevel = 'ok';
  state.rFlags = new Set(['wc']);
  state.rSort = 'dist';
  syncRestoFilterUi();
  setUrgentUi(true, center ? '🔎 Recherche des lieux accessibles avec WC adapté autour de vous…'
    : `🔎 Recherche des lieux accessibles avec WC adapté autour du centre de ${state.city}…`);
  loadRestos().then(() => urgentReport(true));
}
function restoUrgent() {
  if (urgentLocating) return; // recherche de position déjà en cours : un 2e appui ne relance rien
  if (state.rUrgent) { // sortie : on remet les filtres d'avant
    state.rUrgent = false;
    if (urgentPrev) Object.assign(state, urgentPrev, { rFlags: new Set(urgentPrev.rFlags) });
    urgentPrev = null; state.rAccuracy = null;
    syncRestoFilterUi(); setUrgentUi(false);
    loadRestos();
    return;
  }
  if (!navigator.geolocation) return setUrgentUi(false, '⚠️ Géolocalisation indisponible sur cet appareil.', { fallback: true });
  urgentLocating = true;
  setUrgentUi(false, '📍 Recherche de votre position…');
  locateForUrgent().then((pos) => {
    urgentLocating = false;
    enterUrgent({ lat: pos.coords.latitude, lon: pos.coords.longitude }, pos.coords.accuracy);
  }, (err) => {
    urgentLocating = false;
    setUrgentUi(false, err.code === 1 ? urgentDeniedText()
      : '⚠️ Position introuvable (GPS sans signal\u00a0?). Réessayez près d\'une fenêtre ou dehors, ou cherchez autour du centre-ville.', { fallback: true });
  });
}
function urgentFromCity() {
  if (urgentLocating) return;
  enterUrgent(null, null);
}
const plural = (n, s, p = `${s}s`) => (n > 1 ? p : s);
// Message pendant le chargement : dès qu'une source a répondu, on annonce déjà le plus proche (réseau lent)
function urgentInterim() {
  if (!state.rUrgent || state.restosFull === 'ok') return;
  const list = filteredRestos();
  if (!list.length) return;
  const first = list[0], d = restoDistance(first);
  setUrgentUi(true, `⏳ Premier résultat : ${first.title}, à ${fmtDist(d)} à vol d'oiseau. Recherche encore en cours…`);
}
// Résumé vocalisé ; élargit une fois à 5 km si moins de 3 résultats (sauf si le réseau ne répond pas)
function urgentReport(canWiden) {
  if (!state.rUrgent) return;
  const list = filteredRestos();
  const src = state.restosSrc || {};
  const netDown = state.restosStatus === 'error' || (src.al === 'error' && src.osm !== 'ok');
  if (!list.length && state.restosStatus === 'error') {
    return setUrgentUi(true, '📡 Pas de connexion : impossible de charger les lieux ici. Les lieux déjà consultés restent disponibles. Reconnectez-vous puis touchez « Réessayer ».');
  }
  if (list.length < 3 && canWiden && state.rRadius < 5 && !netDown) {
    state.rRadius = 5; $('#r-radius').value = '5';
    setUrgentUi(true, `Peu de résultats tout près : recherche élargie à 5 km…`);
    loadRestos().then(() => urgentReport(false));
    return;
  }
  const notes = [];
  if (src.al === 'error') notes.push(src.osm === 'ok' ? 'les données d\'accessibilité (Acceslibre) n\'ont pas pu être chargées : la liste est incomplète'
    : 'réseau indisponible : résultats issus des données enregistrées, peut-être incomplets');
  else if (src.osm === 'error' || src.osm === 'snapshot') notes.push('une partie des lieux (OpenStreetMap) n\'a pas pu être chargée');
  if (state.rCenter && state.rAccuracy > 100) notes.push(`position approximative (± ${state.rAccuracy >= 1000 ? `${(state.rAccuracy / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(state.rAccuracy / 10) * 10} m`}) : distances indicatives`);
  if (!state.rCenter) notes.push(`distances mesurées depuis le centre de ${state.city}`);
  const tail = notes.length ? ` ⚠️ ${notes.map((n) => n[0].toUpperCase() + n.slice(1)).join('. ')}.` : '';
  if (!list.length) return setUrgentUi(true, `😕 Aucun lieu accessible avec WC adapté connu dans ce rayon. Essayez « ♿ + accès partiel » ou retirez « 🚻 WC adapté » dans les filtres.${tail}`);
  const first = list[0], d = restoDistance(first);
  setUrgentUi(true, `✅ ${list.length} ${plural(list.length, 'lieu', 'lieux')} ${plural(list.length, 'accessible')} avec WC adapté. Le plus proche : ${first.title}, à ${fmtDist(d)} à vol d'oiseau (${etaText(d)}, détours compris en estimation).${tail}`);
}
// Retour dans l'appli après un moment : position rafraîchie, liste recalculée si on a bougé
function urgentResume() {
  if (document.visibilityState !== 'visible' || !state.rUrgent || !state.rCenter || urgentLocating) return;
  if (Date.now() - (state.rUrgentAt || 0) < URGENT_REFRESH_MS) return;
  state.rUrgentAt = Date.now();
  navigator.geolocation?.getCurrentPosition((pos) => {
    if (!state.rUrgent || !state.rCenter) return;
    const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    if (metres(state.rCenter, c) < URGENT_MOVE_M) return;
    state.rCenter = c; state.rAccuracy = pos.coords.accuracy;
    setUrgentUi(true, '📍 Vous avez bougé : liste mise à jour autour de votre nouvelle position…');
    loadRestos().then(() => urgentReport(false));
  }, () => { /* on garde la dernière position connue */ }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 });
}

function restoNear() {
  if (state.rUrgent) return restoUrgent();
  if (state.rCenter) { state.rCenter = null; $('#r-near').setAttribute('aria-pressed', 'false'); loadRestos(); return; }
  if (!navigator.geolocation) return toast('Géolocalisation indisponible');
  toast('📍 Recherche de votre position…');
  navigator.geolocation.getCurrentPosition((p) => {
    state.rCenter = { lat: p.coords.latitude, lon: p.coords.longitude };
    $('#r-near').setAttribute('aria-pressed', 'true');
    loadRestos();
  }, () => toast('Position refusée ou indisponible'), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
}

/* ---- Fiche restaurant ---- */
// Tableau des critères PMR fins : valeur, seuil et origine de chaque information
function pmrCriteriaHtml(r) {
  const p = pmrOf(r);
  const unk = '<span class="badge info">❓ À vérifier</span>';
  const yesNo = (v, yes = 'Oui', no = 'Non') => (v === true ? `<span class="badge ok">✅ ${yes}</span>` : v === false ? `<span class="badge no">❌ ${no}</span>` : unk);
  const cm = (v, min) => (v == null ? unk : `<span class="badge ${v >= min ? 'ok' : v >= min - 3 ? 'warn' : 'no'}">${v >= min ? '✅' : '⚠️'} ${v} cm</span>`);
  const access = (v) => (!v ? unk : `<span class="badge ${v === 'marches' ? 'no' : v === 'rampe-mobile' ? 'warn' : 'ok'}">${esc(ACCESS_TXT[v])}</span>`);
  const rows = [
    ['🚪 Type d\'accès', access(p.entree.value), p.entree.src],
    ...(p.entree.value === 'rampe-mobile' || p.sonnette.value != null ? [['🛎 Sonnette d\'appel', yesNo(p.sonnette.value), p.sonnette.src]] : []),
    ['✅ Entrée praticable (testée)', yesNo(p.entreeTestee.value, 'Oui', 'Difficile'), p.entreeTestee.src],
    ['📏 Porte d\'entrée (≥ 80 cm)', cm(p.porteEntreeCm.value, 80), p.porteEntreeCm.src],
    ['🚻 WC adapté', yesNo(p.wcAdapte.value), p.wcAdapte.src],
    ['🚻 WC utilisable sans aide (testé)', yesNo(p.wcSansAide.value), p.wcSansAide.src],
    ['🚻 Porte des WC (≥ 80 cm)', cm(p.porteWcCm.value, 80), p.porteWcCm.src],
    ['🪑 Hauteur sous table (≥ 70 cm)', cm(p.sousTableCm.value, 70), p.sousTableCm.src],
    ['↔️ Circulation entre les tables', yesNo(p.circulation.value, 'Aisée', 'Difficile'), p.circulation.src],
    ['🌤 Terrasse', yesNo(p.terrasse.value), p.terrasse.src],
    ...(p.terrasse.value !== false ? [['🌤 Terrasse sans ressaut', yesNo(p.terrasseSansRessaut.value, 'Sans marche', 'Ressaut ou marche'), p.terrasseSansRessaut.src]] : []),
    ['🅿️ Parking PMR', yesNo(p.parkingPmr.value), p.parkingPmr.src],
  ];
  return `
      <h4 class="sub-h">Critères détaillés</h4>
      <dl class="truth pmr-fine">
        ${rows.map(([l, v, src]) => `<div class="truth-row"><dt>${l}</dt><dd>${v} ${srcTag(src)}</dd></div>`).join('')}
      </dl>
      <p class="help">« À vérifier » : information absente d'acceslibre et d'OpenStreetMap. Les avis « J'ai testé sur place » la complètent.</p>`;
}

// Bloc « Avis terrain » : compteur récent, résumé des réponses, derniers commentaires, bouton « J'ai testé sur place »
function avisBlockHtml(r) {
  const n = confirmCount(r), last = lastVerifiedOf(r), s = state.avisSummary?.[r.id];
  const recent = Store.recent?.[r.id];
  const done = Store.avisDoneToday(r.id);
  const line = (q, label) => {
    const y = s?.yes[q] || 0, no = s?.no[q] || 0;
    return y + no ? `<li>${label} : <strong>${y} oui</strong> · ${no} non</li>` : '';
  };
  const answers = s ? [line('entree', 'Entrée praticable'), line('wc_sans_aide', 'WC sans aide'), line('circulation', 'Circulation entre les tables'), line('terrasse_sans_ressaut', 'Terrasse sans ressaut')].join('') : '';
  return `
  <div class="confirm-box avis-box">
    <p class="avis-count">${n
      ? `✅ Confirmé <strong>${n} fois</strong>${last ? ` · dernier avis ${esc(agoText(last))}` : ''}${recent != null && recent !== n ? ` · ${recent} ces 90 derniers jours` : ''}`
      : '✅ Pas encore testé sur place par la communauté'}</p>
    ${answers ? `<ul class="avis-sum">${answers}</ul>` : ''}
    ${s?.comments?.length ? `<ul class="avis-comments" aria-label="Derniers commentaires">${s.comments.map((c) => `<li>« ${esc(c.t)} » <small>${esc(agoText(new Date(c.at)))}</small></li>`).join('')}</ul>` : ''}
    <button type="button" class="btn ${done ? 'btn-ghost' : 'btn-primary'}" data-act="avis" aria-haspopup="dialog" ${done ? 'disabled' : ''}>
      ${done ? '✔️ Merci, avis envoyé aujourd\'hui' : '✅ J\'ai testé sur place'}</button>
  </div>`;
}

// Détails pratiques : menu, ambiance sonore, table PMR réservable, réservation (OSM), appel direct
function practicalHtml(r) {
  const s = state.avisSummary?.[r.id];
  const unk = '<span class="badge info">❓ À vérifier</span>';
  const com = srcTag('communaute');
  const menus = s?.menus?.length ? `${s.menus.map((m) => `<span class="badge ok">${MENU_TYPES[m]}</span>`).join(' ')} ${com}` : unk;
  const amb = s?.ambiance ? `<span class="badge ${s.ambiance === 'anime' ? 'warn' : 'ok'}">${AMBIANCES[s.ambiance]}</span> ${com}` : unk;
  const table = s?.tablePmr === true ? `<span class="badge ok">✅ Oui</span> ${com}` : s?.tablePmr === false ? `<span class="badge no">❌ Non</span> ${com}` : unk;
  const phone = validPhone(r.phone);
  return `
      <h4 class="sub-h">🍴 Détails pratiques</h4>
      <dl class="truth pmr-fine">
        <div class="truth-row"><dt>📋 Menu</dt><dd>${menus}</dd></div>
        <div class="truth-row"><dt>🔊 Ambiance sonore habituelle</dt><dd>${amb}</dd></div>
        <div class="truth-row"><dt>♿ Table PMR réservable</dt><dd>${table}</dd></div>
        ${r.reservation ? `<div class="truth-row"><dt>📅 Réservation</dt><dd><span class="badge info">${esc(capitalize(r.reservation))}</span> ${srcTag('osm')}</dd></div>` : ''}
      </dl>
      ${phone ? `<a class="btn btn-primary btn-block resto-call" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">📞 Appeler pour réserver une table PMR · ${esc(phone)}</a>` : ''}`;
}

/* ---- « Prolonger la sortie à proximité » : sorties et balades accessibles à moins de 1 km ---- */
const WALK_OK = ['manuel', 'assist', 'elec'];
function nearbyHtml(r) {
  const now = new Date(), soon = new Date(Date.now() + 14 * 864e5);
  const near = (it) => { const d = destFor(it); return d.ok ? metres(r, { lat: +d.lat, lon: +d.lon }) : Infinity; };
  const events = state.events
    .filter((e) => (e.end || e.start) >= now && e.start <= soon && !e.cancelled && eventAccessible(e))
    .map((e) => ({ it: e, d: near(e) })).filter((x) => x.d <= 1000).sort((a, b) => a.it.start - b.it.start);
  const walks = allWalks().filter((w) => WALK_OK.includes(w.level))
    .map((w) => ({ it: w, d: near(w) })).filter((x) => x.d <= 1000).sort((a, b) => a.d - b.d);
  // 1 sortie + 1 balade si possible, sinon 2 du même type
  const picks = [events[0], walks[0]].filter(Boolean);
  for (const x of [...events.slice(1), ...walks.slice(1)]) { if (picks.length >= 2) break; picks.push(x); }
  const card = ({ it, d }) => {
    const k = kindOf(it);
    const meta = k === 'event' ? `${esc(fmtDay.format(it.start))}${it.venue ? ` · ${esc(it.venue)}` : ''}` : `${esc(it.distance)} km · ${esc(LEVELS[it.level]?.short || '')}`;
    return `<li><a class="near-card" href="#${k}/${encodeURIComponent(it.id)}">
      <span class="near-ico" aria-hidden="true">${k === 'event' ? '🎉' : '🌲'}</span>
      <span><strong>${esc(it.title)}</strong><small>${meta} · à ${fmtDist(d)} (${esc(etaText(d))})</small></span></a></li>`;
  };
  const noWalks = state.trailsStatus === 'idle' ? '<a href="#balades">🌲 Voir les balades accessibles de la ville</a>' : '';
  return `
  <section class="sheet-section" aria-labelledby="near-h">
    <h3 id="near-h">🚶 Prolonger la sortie à proximité</h3>
    ${picks.length ? `<ul class="near-list">${picks.map(card).join('')}</ul>`
      : `<p class="help">Aucune sortie ni balade accessible repérée à moins de 1 km pour les 15 prochains jours.</p>`}
    ${noWalks ? `<p class="help">${noWalks}</p>` : ''}
  </section>`;
}

/* ---- Micro-modale « J'ai testé sur place » ---- */
let avisItem = null;
function openAvis(item) {
  avisItem = item;
  const dlg = $('#avis'), form = $('#avis-form');
  form.reset();
  form.querySelector('.avis-more').open = false;
  $('#avis-place').textContent = item.title;
  $('#avis-left').textContent = '280';
  $('#avis-error').hidden = true;
  dlg.showModal();
  form.querySelector('input[name="entree"]').focus();
}
async function onAvisSubmit(ev) {
  ev.preventDefault();
  const form = ev.target;
  const yn = (name) => { const v = form.elements[name].value; return v === 'oui' ? true : v === 'non' ? false : null; };
  const num = (name, min, max) => { const v = parseInt(form.elements[name].value, 10); return Number.isFinite(v) && v >= min && v <= max ? v : null; };
  const a = {
    entree: yn('entree'), wc_sans_aide: yn('wc'), circulation: yn('circulation'),
    terrasse_sans_ressaut: yn('terrasse'), porte_wc_cm: num('porte_wc', 40, 200), sous_table_cm: num('sous_table', 40, 120),
    commentaire: form.elements.commentaire.value.trim().slice(0, 280) || null,
    menu: (() => { const m = [...form.querySelectorAll('input[name="menu"]:checked')].map((x) => x.value).filter((x) => MENU_TYPES[x]); return m.length ? m : null; })(),
    ambiance: AMBIANCES[form.elements.ambiance.value] ? form.elements.ambiance.value : null,
    table_pmr: yn('table_pmr'),
  };
  if (Object.values(a).every((v) => v === null)) {
    $('#avis-error').hidden = false;
    form.querySelector('input[name="entree"]').focus();
    return;
  }
  const btn = form.querySelector('[type="submit"]');
  btn.disabled = true;
  try {
    await Store.addAvis(avisItem.id, a);
    [state.confirmations] = await Promise.all([Store.confirmations(), loadAvis()]);
    $('#avis').close();
    toast('✅ Merci ! Votre avis aide toute la communauté');
    openSheet(avisItem);
    renderRestos();
  } catch (err) {
    console.error(err);
    toast('Échec de l\'envoi, réessayez');
  } finally { btn.disabled = false; }
}

/* ---------------------------------------------------------------------
   LISTES THÉMATIQUES : ajout, gestion, partage par lien
   --------------------------------------------------------------------- */
const KIND_ICO = { resto: '🍽️', place: '🎸', event: '🎉', walk: '🌲' };
const KIND_TXT = { resto: 'Restaurant', place: 'Lieu', event: 'Sortie', walk: 'Balade' };
let pickerItem = null;

function openListPicker(item) {
  pickerItem = item;
  renderListPicker();
  $('#lists-dlg').showModal();
  $('#lists-dlg input[type="checkbox"], #lp-name')?.focus();
}
function renderListPicker() {
  const item = pickerItem, lists = Lists.all();
  $('#lp-title').textContent = item.title;
  $('#lp-lists').innerHTML = lists.length
    ? lists.map((l) => `<li><label class="lp-row"><input type="checkbox" data-list="${l.id}" ${Lists.has(l.id, item.id) ? 'checked' : ''}>
        <span>${esc(l.emoji)} ${esc(l.name)} <small>(${l.items.length})</small></span></label></li>`).join('')
    : '<li class="help">Aucune liste pour l\'instant : créez-en une ci-dessous.</li>';
  const sugg = LIST_SUGGESTIONS.filter((x) => !lists.some((l) => norm(l.name) === norm(x.name)));
  $('#lp-sugg').innerHTML = sugg.map((x) => `<button type="button" class="chip" data-sugg="${esc(x.name)}" data-emoji="${x.emoji}">${x.emoji} ${esc(x.name)}</button>`).join('');
  $('#lp-sugg').hidden = !sugg.length;
}
function refreshListsButton() {
  const b = $('#sheet [data-act="lists"]');
  if (b && currentItem) { const n = Lists.listsOf(currentItem.id).length; b.textContent = `📋 Listes${n ? ` (${n})` : ''}`; }
}

// Lien de partage : #liste/<base64url({ n: nom, e: emoji, i: [[id, type, titre, lat, lon, niveau]] })>, 30 lieux max
const b64url = (str) => btoa(String.fromCharCode(...new TextEncoder().encode(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
function shareUrlFor(name, emoji, items) {
  const pos = (it) => { const d = destFor(it); return d.ok ? [+(+d.lat).toFixed(5), +(+d.lon).toFixed(5)] : [null, null]; };
  const payload = { n: name, e: emoji, i: items.slice(0, 30).map((it) => [it.id, kindOf(it), String(it.title || '').slice(0, 80), ...pos(it), it.level || it.wheelchair || ''].map((v) => v ?? '')) };
  return `${location.origin}${location.pathname}#liste/${b64url(JSON.stringify(payload))}`;
}
async function shareList(name, emoji, items) {
  if (!items.length) return toast('Cette liste est vide');
  const url = shareUrlFor(name, emoji, items);
  const text = `${emoji} ${name} — ${items.length} lieu${items.length > 1 ? 'x' : ''} accessible${items.length > 1 ? 's' : ''} sur Roule & Sors`;
  try {
    if (navigator.share) await navigator.share({ title: name, text, url });
    else { await navigator.clipboard.writeText(url); toast('🔗 Lien de la liste copié'); }
  } catch (err) {
    if (err?.name !== 'AbortError') { try { await navigator.clipboard.writeText(url); toast('🔗 Lien de la liste copié'); } catch { prompt('Copiez ce lien :', url); } }
  }
  if (items.length > 30) toast('Seuls les 30 premiers lieux sont dans le lien');
}

// Lieux reçus par lien : fiches allégées (titre, position, GPS PMR) tant que la vraie fiche n'est pas chargée
const sharedItems = new Map();
let sharedList = null;
function parseSharedList(code) {
  try {
    const p = JSON.parse(unb64url(code));
    if (!p || !Array.isArray(p.i)) return null;
    const items = p.i.slice(0, 30).map(([id, kind, title, lat, lon, level]) => ({
      id: String(id).slice(0, 160), kind: ['resto', 'place', 'event', 'walk'].includes(kind) ? kind : 'event',
      title: String(title || 'Lieu').slice(0, 80), lat: Number.isFinite(+lat) && lat !== '' ? +lat : null, lon: Number.isFinite(+lon) && lon !== '' ? +lon : null,
      level: String(level || '').slice(0, 20), lite: true, rtype: 'restaurant',
    })).filter((x) => x.id);
    return { name: String(p.n || 'Liste partagée').slice(0, 40), emoji: String(p.e || '📋').slice(0, 4), items };
  } catch { return null; }
}
function liteSheet(item) {
  const d = destFor(item);
  return `
  <div class="sheet-body">
    <p class="kicker">${KIND_ICO[item.kind] || '📍'} ${KIND_TXT[item.kind] || 'Lieu'} · reçu dans une liste partagée</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(item.title)}</h2>
    <p class="help">La fiche complète n'est pas chargée pour la ville affichée.</p>
    ${actionsHtml(item)}
    ${item.kind === 'resto' && d.ok ? '<button type="button" class="btn btn-primary btn-block" data-act="load-around">🍽️ Afficher la fiche complète (charge les restaurants autour)</button>' : ''}
  </div>`;
}

// Fenêtre « Mes listes » (mode perso) ou « Liste partagée » (mode reçu)
function openMyLists(shared = null) {
  sharedList = shared;
  renderMyLists();
  const dlg = $('#mylists-dlg');
  if (!dlg.open) dlg.showModal();
  $('#ml-title').focus();
}
function itemRow(it, listId) {
  const k = kindOf(it), d = state.rOrigin && it.lat != null ? metres(state.rOrigin, it) : null;
  return `<li class="ml-item">
    <a href="#${k}/${encodeURIComponent(it.id)}" data-close-lists>${KIND_ICO[k] || '📍'} <span>${esc(it.title)}</span>${d ? ` <small>${fmtDist(d)}</small>` : ''}</a>
    ${listId ? `<button type="button" class="btn btn-ghost btn-icon" data-ml-remove="${esc(it.id)}" data-ml-list="${listId}" aria-label="Retirer ${esc(it.title)} de la liste">✕</button>` : ''}
  </li>`;
}
function renderMyLists() {
  const box = $('#ml-body');
  if (sharedList) {
    $('#ml-title').textContent = `${sharedList.emoji} ${sharedList.name}`;
    box.innerHTML = `<p class="help">Liste partagée avec vous · ${sharedList.items.length} lieu${sharedList.items.length > 1 ? 'x' : ''}</p>
      <ul class="ml-items">${sharedList.items.map((it) => itemRow(it, null)).join('')}</ul>
      <button type="button" class="btn btn-primary btn-block" id="ml-save-shared">💾 Enregistrer dans mes listes</button>`;
    return;
  }
  $('#ml-title').textContent = '📋 Mes listes';
  const favs = Object.values(Favs.all());
  const block = (id, emoji, name, items, custom) => `
    <section class="ml-list" aria-labelledby="mlh-${id}">
      <h3 id="mlh-${id}">${esc(emoji)} ${esc(name)} <small>(${items.length})</small></h3>
      ${items.length ? `<ul class="ml-items">${items.map((it) => itemRow(it, custom ? id : null)).join('')}</ul>` : `<p class="help">Liste vide : ajoutez des lieux avec le bouton « ${custom ? '📋 Listes' : '⭐ Favoris'} » d'une fiche.</p>`}
      <div class="actions-row">
        <button type="button" class="btn btn-ghost" data-ml-share="${id}" ${items.length ? '' : 'disabled'}>📤 Partager la sélection</button>
        ${custom ? `<button type="button" class="btn btn-ghost" data-ml-rename="${id}">✏️ Renommer</button>
          <button type="button" class="btn btn-ghost" data-ml-delete="${id}">🗑 Supprimer</button>` : ''}
      </div>
    </section>`;
  box.innerHTML = block('favs', '⭐', 'Favoris', favs, false)
    + Lists.all().map((l) => block(l.id, l.emoji, l.name, l.items, true)).join('')
    + `<form class="ml-new" id="ml-new"><label for="ml-new-name" class="label">Nouvelle liste</label>
        <div class="ml-new-row"><input id="ml-new-name" class="input" maxlength="40" placeholder="Ex : Anniversaire de Léa" autocomplete="off">
        <button type="submit" class="btn btn-primary">Créer</button></div></form>`;
}
function setupLists() {
  // Sélecteur « Ajouter à une liste »
  $('#lists-dlg').addEventListener('change', (e) => {
    const id = e.target.dataset?.list;
    if (!id || !pickerItem) return;
    const on = Lists.toggle(id, pickerItem);
    toast(on ? `📋 Ajouté à « ${Lists.get(id).name} »` : `Retiré de « ${Lists.get(id).name} »`);
    renderListPicker(); refreshListsButton();
    $(`#lists-dlg input[data-list="${id}"]`)?.focus();
  });
  $('#lists-dlg').addEventListener('click', (e) => {
    const s = e.target.closest('[data-sugg]');
    if (s) { const l = Lists.create(s.dataset.sugg, s.dataset.emoji); if (l && !Lists.has(l.id, pickerItem.id)) Lists.toggle(l.id, pickerItem); toast(`📋 Ajouté à « ${l.name} »`); renderListPicker(); refreshListsButton(); $(`#lists-dlg input[data-list="${l.id}"]`)?.focus(); }
  });
  $('#lp-new').addEventListener('submit', (e) => {
    e.preventDefault();
    const l = Lists.create($('#lp-name').value);
    if (!l) return $('#lp-name').focus();
    if (!Lists.has(l.id, pickerItem.id)) Lists.toggle(l.id, pickerItem);
    $('#lp-name').value = '';
    toast(`📋 Ajouté à « ${l.name} »`); renderListPicker(); refreshListsButton();
  });
  $('#lp-done').addEventListener('click', () => $('#lists-dlg').close());
  $('#lp-open-all').addEventListener('click', () => { $('#lists-dlg').close(); openMyLists(); });
  $('#lists-dlg').addEventListener('close', () => $('#sheet [data-act="lists"]')?.focus());

  // Fenêtre « Mes listes »
  $('#mylists-dlg').addEventListener('click', async (e) => {
    const t = e.target.closest('button, a');
    if (!t) return;
    if (t.matches('[data-close-lists]')) { $('#mylists-dlg').close(); return; } // le lien ouvre la fiche
    if (t.dataset.mlShare) {
      const id = t.dataset.mlShare;
      if (id === 'favs') return shareList('Mes favoris', '⭐', Object.values(Favs.all()));
      const l = Lists.get(id); return l && shareList(l.name, l.emoji, l.items);
    }
    if (t.dataset.mlRename) { const l = Lists.get(t.dataset.mlRename); const n = prompt('Nouveau nom de la liste :', l?.name || ''); if (n) { Lists.rename(l.id, n); renderMyLists(); } return; }
    if (t.dataset.mlDelete) { const l = Lists.get(t.dataset.mlDelete); if (l && confirm(`Supprimer la liste « ${l.name} » (${l.items.length} lieu${l.items.length > 1 ? 'x' : ''}) ?`)) { Lists.remove(l.id); renderMyLists(); toast('Liste supprimée'); } return; }
    if (t.dataset.mlRemove) { Lists.removeItem(t.dataset.mlList, t.dataset.mlRemove); renderMyLists(); toast('Retiré de la liste'); return; }
    if (t.id === 'ml-save-shared' && sharedList) {
      const l = Lists.create(sharedList.name, sharedList.emoji);
      sharedList.items.forEach((it) => { if (!Lists.has(l.id, it.id)) Lists.toggle(l.id, it); });
      toast(`💾 Liste « ${l.name} » enregistrée`);
      sharedList = null; renderMyLists();
    }
    if (t.id === 'ml-close') $('#mylists-dlg').close();
  });
  $('#mylists-dlg').addEventListener('submit', (e) => {
    if (e.target.id !== 'ml-new') return;
    e.preventDefault();
    const l = Lists.create($('#ml-new-name').value);
    if (l) { renderMyLists(); toast(`📋 Liste « ${l.name} » créée`); $('#ml-new-name').focus(); }
  });
  $('#mylists-dlg').addEventListener('close', () => { if (location.hash.startsWith('#liste')) history.replaceState(null, '', '#restos'); });
  $('#r-lists').addEventListener('click', () => openMyLists());
}

// Bloc « Sources & fraîcheur » : chaque source, son statut et sa date
function sourcesHtml(r) {
  const list = restoSources(r);
  return `
      <h4 class="sub-h">Sources &amp; fraîcheur</h4>
      <ul class="src-list">
        ${list.map((x) => `<li class="${SRC[x.src].cls}"><span class="src-ico" aria-hidden="true">${SRC[x.src].ico}</span>
          <span><strong>${SRC[x.src].txt}</strong> · ${esc(x.note)}${x.dateTxt ? ` · <span class="src-date">${esc(x.dateTxt)}</span>` : ''}
          ${x.url ? ` · <a href="${esc(x.url)}" target="_blank" rel="noopener">voir<span class="sr-only"> la source ${SRC[x.src].txt} (nouvel onglet)</span></a>` : ''}</span></li>`).join('')}
        ${list.some((x) => x.src === 'communaute') ? '' : '<li class="src-none"><span class="src-ico" aria-hidden="true">✅</span><span><strong>Communauté</strong> · aucun test sur place pour l\'instant</span></li>'}
      </ul>`;
}

function restoSheet(r) {
  const t = RTYPES[r.rtype] || RTYPES.restaurant;
  const a = r.a11y || {};
  const lv = RLEVEL[restoLevel(r)];
  const d = restoDistance(r);
  const row = (label, val) => `<div class="truth-row"><dt>${label}</dt><dd>${val}</dd></div>`;
  const tri = (v) => triBadge(v === 'oui' ? 'oui' : v === 'non' || v === 'aucun' ? 'non' : 'averifier');
  const entryBadge = a.entry === 'partiel' || (!a.entry && r.level === 'partiel') ? '<span class="badge warn">⚠️ Partielle</span>'
    : tri(a.entry || (r.level === 'ok' ? 'oui' : r.level === 'non' ? 'non' : null));
  const osmEdit = r.osmType ? `https://www.openstreetmap.org/edit?${r.osmType}=${r.osmId}` : '';
  const phone = validPhone(r.phone);
  const extras = [
    a.call ? '🔔 Sonnette ou dispositif d\'appel à l\'entrée' : '',
    a.help ? '🙋 Aide du personnel possible à l\'entrée' : '',
    a.staff ? '👥 Personnel formé à l\'accueil des personnes handicapées' : '',
    a.hearing ? '🦻 Équipement pour malentendants' : '',
    a.transport ? '🚌 Arrêt de transport en commun à proximité' : '',
    a.door ? `🚪 Porte ${esc(a.door)}` : '',
  ].filter(Boolean);
  return `
  <div class="sheet-hero" style="--g1:${t.g[0]};--g2:${t.g[1]}"><span aria-hidden="true">${t.emoji}</span></div>
  <div class="sheet-body">
    <p class="kicker">${t.emoji} ${esc(t.label)}${r.cuisineTxt ? ` · ${esc(r.cuisineTxt)}` : ''}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(r.title)}</h2>
    ${r.address ? `<p class="sheet-meta">📍 ${esc(r.address)}, ${esc(r.city)}${d ? ` · ${fmtDist(d)}` : ''}</p>` : ''}
    ${d && state.rCenter ? `<p class="sheet-meta">🧭 <strong>${esc(etaText(d))}</strong> depuis votre position</p>` : ''}
    ${r.hours ? `<p class="sheet-meta">🕒 ${esc(r.hours)}</p>` : ''}
    <ul class="badges">${restoBadges(r, { inSheet: true })}</ul>

    ${actionsHtml(r)}
    ${phone || r.website ? `<div class="actions-row resto-contact">
      ${phone ? `<a class="btn btn-ghost" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">📞 Appeler · ${esc(phone)}</a>` : ''}
      ${r.website ? `<a class="btn btn-ghost" href="${esc(r.website)}" target="_blank" rel="noopener noreferrer">🌐 Site · menu · réservation<span class="sr-only"> (nouvel onglet)</span></a>` : ''}
    </div>` : ''}

    <section class="sheet-section" aria-labelledby="resto-h">
      <h3 id="resto-h">♿ Fiche Vérité PMR</h3>
      <dl class="truth">
        ${row('♿ Entrée en fauteuil', entryBadge)}
        ${a.notes?.length ? row('🚪 Détail de l\'entrée', esc(capitalize(a.notes.join(' · ')))) : ''}
        ${r.source !== 'osm' ? row('🍽 Salle sans marche', tri(a.inside)) : ''}
        ${row('🏅 Niveau de confiance', trustOf(r) === 'communaute' ? trustBadge(r) : r.source !== 'osm'
          ? '<span class="badge trust-community">🏛 Déclaré sur acceslibre</span>' : '<span class="badge warn">❓ OpenStreetMap, non vérifié</span>')}
      </dl>
      ${pmrCriteriaHtml(r)}
      ${a.warns?.length ? `<p class="help resto-warn">⚠️ ${esc(a.warns.join(' · '))}</p>` : ''}
      ${extras.length ? `<ul class="resto-extras">${extras.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
      ${r.wheelNote ? `<p class="help">📝 ${esc(r.wheelNote)}</p>` : ''}
      ${practicalHtml(r)}
      ${avisBlockHtml(r)}
      ${sourcesHtml(r)}
      <p class="help">Une info fausse ou manquante ?</p>
      <div class="actions-row">
        ${r.alUrl ? `<a class="btn btn-ghost" href="${esc(r.alUrl)}" target="_blank" rel="noopener">🏛 Fiche complète acceslibre<span class="sr-only"> (nouvel onglet)</span></a>`
          : `<a class="btn btn-ghost" href="https://acceslibre.beta.gouv.fr/contrib/start/" target="_blank" rel="noopener">🏛 Ajouter sur acceslibre<span class="sr-only"> (nouvel onglet)</span></a>`}
        ${osmEdit ? `<a class="btn btn-ghost" href="${esc(osmEdit)}" target="_blank" rel="noopener">🗺️ Corriger sur OSM<span class="sr-only"> (nouvel onglet)</span></a>` : ''}
      </div>
    </section>
    ${nearbyHtml(r)}
  </div>`;
}

/* ---------------------------------------------------------------------
   11. FICHES (dialog)
   --------------------------------------------------------------------- */
function actionsHtml(item) {
  const d = destFor(item);
  const fav = Favs.has(item.id);
  return `
  <div class="actions">
    ${d.ok
      ? `<a class="btn btn-gps" href="${esc(gpsUrl(d.lat, d.lon, d.name, d.addr, d.parking))}" target="_blank" rel="noopener" data-gps>🧭 Y aller avec GPS PMR<span class="sr-only"> (nouvel onglet)</span></a>`
      : `<p class="help">Position inconnue : impossible de lancer le guidage GPS PMR.</p>`}
    <div class="actions-row">
      <button type="button" class="btn btn-ghost" data-act="share">📤 Partager</button>
      <button type="button" class="btn btn-ghost" data-act="fav" aria-pressed="${fav}">⭐ ${fav ? 'Favori' : 'Favoris'}</button>
      <button type="button" class="btn btn-ghost" data-act="lists" aria-haspopup="dialog">📋 Listes${(() => { const n = Lists.listsOf(item.id).length; return n ? ` (${n})` : ''; })()}</button>
      <button type="button" class="btn btn-ghost" data-act="close">Fermer</button>
    </div>
  </div>`;
}

function confirmHtml(item) {
  const n = confirmCount(item);
  const voted = Store.hasVoted(item.id);
  return `
  <div class="confirm-box">
    <span><strong>${n}</strong> confirmation${n > 1 ? 's' : ''} sur place en fauteuil${(() => { const l = lastVerifiedOf(item); return l ? ` · dernière ${esc(agoText(l))}` : ''; })()}</span>
    <button type="button" class="btn ${voted ? 'btn-ghost' : 'btn-primary'}" data-act="confirm" ${voted ? 'aria-disabled="true"' : ''}>
      ${voted ? '✔ Vous avez confirmé' : '✅ Infos confirmées sur place'}
    </button>
  </div>`;
}


/* ---------------------------------------------------------------------
   TARIF, BILLETTERIE, ACCOMPAGNANT
   Supabase (rs_items) : colonnes tarif / billetterie_url / gratuit_accompagnant.
   Les anciennes fiches gardent aussi ces infos dans data (price, ticketUrl, pmr.companionFree) :
   la colonne est prioritaire, le JSON sert de repli.
   --------------------------------------------------------------------- */
function eventColumns(kind, d) {
  if (kind !== 'event') return {};
  return {
    tarif: (d.price || '').trim().slice(0, 60) || null,
    billetterie_url: ticketUrl(d.ticketUrl) || null,
    gratuit_accompagnant: d.pmr?.companionFree === true,
  };
}

function fromRow(r) {
  const d = r.data || {};
  const item = { ...d, id: `sb-${r.id}`, kind: r.kind, source: 'user',
    confirmationsCount: r.confirmations_count || 0, lastVerifiedAt: r.last_verified_at || null };
  if (r.kind === 'event') {
    item.price = r.tarif ?? d.price ?? '';
    item.ticketUrl = r.billetterie_url ?? d.ticketUrl ?? '';
    // Case non cochée = « non renseigné » (et non « payant ») : on garde l'info d'origine
    item.pmr = { ...(d.pmr || {}), companionFree: r.gratuit_accompagnant === true ? true : (d.pmr?.companionFree ?? null) };
  }
  return item;
}

// Lien de billetterie : http(s) uniquement, sans espace ni caractère HTML (javascript:, data:… refusés)
function ticketUrl(u) {
  const v = String(u || '').trim();
  if (!/^https?:\/\/[^\s<>"']+$/i.test(v) || v.length > 500) return '';
  return safeUrl(v);
}

// Analyse du tarif saisi : 'free' | 'amount' | 'text' | 'none'
const fmtEuroInt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const fmtEuroDec = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtEuro = { format: (n) => (Number.isInteger(n) ? fmtEuroInt : fmtEuroDec).format(n) }; // 15 € · 12,50 €
function priceInfo(raw) {
  const full = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!full) return { kind: 'none', label: 'Tarif non renseigné', full };
  const t = full.toLowerCase();
  if (/^0+([.,]0+)?\s*(€|eur|euros?)?$/.test(t) || /^(gratuit|gratuite|free|entr[ée]e libre|libre|offert)\b/.test(t)) {
    return { kind: 'free', label: 'Gratuit', full };
  }
  const num = (x) => parseFloat(x.replace(',', '.'));
  let m = t.match(/^(\d+(?:[.,]\d{1,2})?)\s*(€|eur|euros?)?$/);
  if (m) return { kind: 'amount', label: fmtEuro.format(num(m[1])), full };
  m = t.match(/^(?:de\s+)?(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur|euros?)?\s*(?:-|–|à)\s*(\d+(?:[.,]\d{1,2})?)\s*(€|eur|euros?)?$/);
  if (m) return { kind: 'amount', label: `${fmtEuro.format(num(m[1])).replace(/\s?€/, '')} – ${fmtEuro.format(num(m[2]))}`, full };
  // Montant suivi d'une précision (« 15€ - accompagnant gratuit ») : montant formaté, précision dans la fiche
  m = t.match(/^(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur\b|euros?\b)/);
  if (m) return { kind: 'text', label: fmtEuro.format(num(m[1])), full };
  // Texte libre (ex. conditions OpenAgenda) : version courte sur la carte, texte complet dans la fiche
  return { kind: 'text', label: full.length > 34 ? `${full.slice(0, 32)}…` : full, full };
}

function priceBadge(e, { inSheet = false } = {}) {
  const p = priceInfo(e.price);
  if (p.kind === 'free') return '<span class="badge price-free"><span aria-hidden="true">🎉</span> Gratuit</span>';
  if (p.kind === 'amount') return `<span class="badge price-amount"><span aria-hidden="true">💶</span> ${esc(p.label)}</span>`;
  if (p.kind === 'text') return `<span class="badge price-amount" title="${esc(p.full)}"><span aria-hidden="true">💶</span> ${esc(p.label)}</span>`;
  return inSheet ? '<span class="badge price-none">Tarif non renseigné</span>' : '';
}

function ticketBlock(url, price) {
  if (url) {
    let host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* lien déjà validé */ }
    return `<p class="ticket-cta">
      <a class="btn btn-ticket btn-block" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
        🎟 Billetterie officielle / Réserver<span class="sr-only"> (s'ouvre dans un nouvel onglet)</span>
      </a>
      ${host ? `<span class="help">Site : ${esc(host)}</span>` : ''}
    </p>`;
  }
  if (price.kind === 'free') return '<p class="free-note"><span aria-hidden="true">✅</span> Entrée libre (pas de réservation en ligne indiquée)</p>';
  return '';
}

function eventSheet(e) {
  const c = CATS[e.category] || CATS.autre;
  const ticket = ticketUrl(e.ticketUrl);
  const price = priceInfo(e.price);
  const dateTxt = e.end && !sameDay(e.start, e.end) && e.end - e.start > 36 * 3600e3
    ? `Du ${fmtDay.format(e.start)} au ${fmtDay.format(e.end)}`
    : fmtFull.format(e.start);
  return `
  ${media(e, 'sheet-hero')}</div>
  <div class="sheet-body">
    <p class="kicker">${c.emoji} ${esc(c.label)}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(e.title)}</h2>
    <p class="sheet-meta">🗓 ${esc(dateTxt)}</p>
    <p class="sheet-meta">📍 ${esc([e.venue, e.address, e.city].filter(Boolean).join(', '))}</p>
    ${venueLine(e)}
    <ul class="badges price-row" aria-label="Tarif">
      ${li(priceBadge(e, { inSheet: true }))}
      ${e.pmr?.companionFree === true ? li(companionBadge(true)) : ''}
    </ul>
    ${price.kind === 'text' && price.full.length > price.label.length ? `<p class="sheet-meta">💶 ${esc(price.full)}</p>` : ''}
    ${ticketBlock(ticket, price)}
    <ul class="badges">${li(trustBadge(e))}</ul>
    ${e.source === 'demo' ? '<p class="demo-flag">🧪 Fiche de démonstration : ces informations sont fictives.</p>' : ''}

    ${actionsHtml(e)}

    <section class="sheet-section" aria-labelledby="truth-h">
      <h3 id="truth-h">♿ Fiche Vérité PMR</h3>
      <dl class="truth">
        ${e.source === 'openagenda' ? `<div class="truth-row"><dt>♿ Accès fauteuil (organisateur)</dt><dd>${triBadge(e.declaredMI ? 'oui' : 'averifier')}</dd></div>` : ''}
        <div class="truth-row"><dt>👁 Visibilité scène / plateforme PMR</dt><dd>${triBadge(e.pmr?.stage)}</dd></div>
        <div class="truth-row"><dt>🚻 Toilettes PMR ouvertes en soirée</dt><dd>${triBadge(e.pmr?.toilets)}</dd></div>
        <div class="truth-row"><dt>🎟 Tarif &amp; accompagnant</dt><dd class="dd-badges">${priceBadge(e, { inSheet: true })} ${companionBadge(e.pmr?.companionFree)}</dd></div>
        ${AMBIANCES[e.practical?.ambiance] ? `<div class="truth-row"><dt>🔊 Ambiance sonore</dt><dd><span class="badge ${e.practical.ambiance === 'anime' ? 'warn' : 'ok'}">${AMBIANCES[e.practical.ambiance]}</span></dd></div>` : ''}
        ${e.practical?.pmrBooking ? '<div class="truth-row"><dt>♿ Place PMR réservable</dt><dd><span class="badge ok">✅ Oui, à l\'avance</span></dd></div>' : ''}
        <div class="truth-row"><dt>🏅 Niveau de confiance</dt><dd>${trustBadge(e, { inSheet: true })}</dd></div>
      </dl>
      ${confirmHtml(e)}
    </section>

    ${e.description ? `<section class="sheet-section"><h3>À savoir</h3><p>${esc(e.description).slice(0, 1200)}</p></section>` : ''}
    ${e.url ? `<p class="help"><a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">Voir sur OpenAgenda</a></p>` : ''}
  </div>`;
}

function trailSheet(w) {
  const lvl = LEVELS[w.level] || LEVELS.inconnu;
  const ev = w.ev || { shares: {} };
  const bar = (v, cls, label) => (pct(v || 0) >= 1 ? `<span class="bar ${cls}" style="width:${pct(v)}%" title="${label} ${pct(v)} %"></span>` : '');
  return `
  ${media({ ...w }, 'sheet-hero')}</div>
  <div class="sheet-body">
    <p class="kicker">${w.emoji} ${esc(w.kindLabel)} · autour de ${esc(w.city)}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(w.title)}</h2>
    ${w.network ? `<p class="sheet-meta">${esc(w.network)}${w.operator ? ` · ${esc(w.operator)}` : ''}</p>` : ''}
    <ul class="badges"><li><span class="badge ${levelCls(w.level)}">${esc(lvl.label)}</span></li></ul>

    ${actionsHtml(w)}

    <section class="sheet-section" aria-labelledby="trail-h">
      <h3 id="trail-h">Évaluation fauteuil</h3>
      <div class="stats">
        <div class="stat"><b>${esc(w.distance)}</b><span>km dans le rayon</span></div>
        <div class="stat"><b id="trail-slope">${w.slope !== '' ? `${esc(w.slope)} %` : '…'}</b><span>pente max (IGN)</span></div>
        <div class="stat"><b id="trail-climb">…</b><span>dénivelé +</span></div>
      </div>
      <p class="label" style="margin:14px 0 6px">Revêtement des tronçons</p>
      <div class="surface-bar" role="img" aria-label="${esc(w.surface)}">
        ${bar(ev.shares.paved, 'paved', 'Enrobé')}${bar(ev.shares.compact, 'compact', 'Stabilisé')}${bar(ev.shares.rough, 'rough', 'Terre, gravier, herbe')}${bar(ev.shares.unknown, 'unknown', 'Non renseigné')}
      </div>
      <p class="help">${esc(w.surface)}</p>
      <dl class="truth">
        <div class="truth-row"><dt>🪜 Marches / escaliers</dt><dd>${ev.steps ? `<span class="badge no">❌ ${ev.steps} passage${ev.steps > 1 ? 's' : ''}</span>` : '<span class="badge ok">✅ Aucune</span>'}</dd></div>
        <div class="truth-row"><dt>⛰ Sentier de montagne</dt><dd>${ev.mountain ? '<span class="badge no">❌ Oui</span>' : '<span class="badge ok">✅ Non</span>'}</dd></div>
        <div class="truth-row"><dt>🚗 Portions sur route</dt><dd>${pct(ev.road || 0)} %</dd></div>
        ${w.wcTag ? `<div class="truth-row"><dt>♿ Indiqué dans OSM</dt><dd>${triBadge(w.wcTag === 'yes' ? 'oui' : w.wcTag === 'no' ? 'non' : 'averifier')}</dd></div>` : ''}
      </dl>
      <p class="help">Méthode : un sentier est « manuel » s'il est enrobé à 85 % ou plus et sans pente forte, « 3e roue » si 80 % est enrobé ou stabilisé, « électrique » à partir de 60 %. Toute marche ou difficulté montagne le classe « non adapté ». Pente : altimétrie IGN au mètre.</p>
      <div id="mini-map" class="map-mini" role="img" aria-label="Carte du sentier ${esc(w.title)}"></div>
      ${walkExtrasHtml(w)}
      ${confirmHtml(w)}
      <p class="help"><a href="https://www.openstreetmap.org/relation/${encodeURIComponent(w.osmRel)}" target="_blank" rel="noopener">Voir ou corriger ce sentier sur OpenStreetMap<span class="sr-only"> (nouvel onglet)</span></a></p>
    </section>
    ${w.description ? `<section class="sheet-section"><h3>À savoir</h3><p>${esc(w.description)}</p></section>` : ''}
  </div>`;
}

function geotrekSheet(w) {
  const lvl = LEVELS[w.level] || LEVELS.assist;
  const row = (ico, label, val) => (val ? `<div class="truth-row"><dt>${ico} ${label}</dt><dd>${esc(val)}</dd></div>` : '');
  return `
  ${media({ ...w }, 'sheet-hero')}</div>
  <div class="sheet-body">
    <p class="kicker">🏞️ Rando officielle · ${esc(w.producer)}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(w.title)}</h2>
    <p class="sheet-meta">📍 Départ : ${esc(w.departure || w.city)}</p>
    <ul class="badges"><li><span class="badge ${levelCls(w.level)}">${esc(lvl.label)}</span></li><li>${trustBadge(w)}</li></ul>

    ${actionsHtml(w)}

    <section class="sheet-section" aria-labelledby="gt-h">
      <h3 id="gt-h">Accessibilité (saisie par le gestionnaire)</h3>
      <div class="stats">
        <div class="stat"><b>${esc(w.distance)}</b><span>km</span></div>
        <div class="stat"><b>${w.ascent != null ? `${esc(Math.round(w.ascent))} m` : '—'}</b><span>dénivelé +</span></div>
        <div class="stat"><b>${w.duration ? `${esc(String(w.duration).replace('.', ','))} h` : '—'}</b><span>durée</span></div>
      </div>
      <dl class="truth" style="margin-top:12px">
        ${row('📐', 'Pente', w.acc?.slope)}${row('↔️', 'Largeur', w.acc?.width)}${row('🛣', 'Revêtement', w.acc?.covering)}
        ${row('☀️', 'Exposition', w.acc?.exposure)}${row('🪧', 'Signalétique', w.acc?.signage)}${row('💡', 'Conseils', w.acc?.advice)}
      </dl>
      <div id="mini-map" class="map-mini" role="img" aria-label="Carte de la randonnée ${esc(w.title)}"></div>
      ${walkExtrasHtml(w)}
      ${w.pdf ? `<p><a class="btn btn-ghost btn-block" href="${esc(w.pdf)}" target="_blank" rel="noopener">📄 Fiche officielle (PDF)<span class="sr-only"> (nouvel onglet)</span></a></p>` : ''}
      ${confirmHtml(w)}
    </section>
    ${w.description ? `<section class="sheet-section"><h3>À savoir</h3><p>${esc(w.description)}</p></section>` : ''}
    <p class="help">Source : ${esc(w.producer)} (Geotrek). Données publiques réutilisées telles quelles.</p>
  </div>`;
}

function walkSheet(w) {
  if (w.source === 'geotrek') return geotrekSheet(w);
  if (w.source === 'osm-trail') return trailSheet(w);
  const lvl = LEVELS[w.level] || LEVELS.elec;
  const p = w.parking || {};
  return `
  ${media({ ...w, emoji: w.emoji || '🌲', g: w.g || ['#2b9348', '#606c38'] }, 'sheet-hero')}</div>
  <div class="sheet-body">
    <p class="kicker">🌲 Balade · ${esc(w.city)}</p>
    <h2 class="sheet-title" id="sheet-title" tabindex="-1">${esc(w.title)}</h2>
    <ul class="badges">
      <li><span class="badge ${w.level === 'manuel' ? 'ok' : w.level === 'assist' ? 'info' : 'warn'}">${esc(lvl.label)}</span></li>
      <li>${trustBadge(w)}</li>
    </ul>
    ${w.source === 'demo' ? '<p class="demo-flag">🧪 Données indicatives à confirmer sur place (pentes, revêtement, parking).</p>' : ''}

    ${actionsHtml(w)}

    <section class="sheet-section" aria-labelledby="walk-h">
      <h3 id="walk-h">Le parcours</h3>
      <div class="stats">
        <div class="stat"><b>${esc(w.distance)}</b><span>km</span></div>
        <div class="stat"><b>${esc(w.slope)} %</b><span>pente max</span></div>
        <div class="stat"><b aria-hidden="true">${w.level === 'manuel' ? '♿' : w.level === 'assist' ? '🦾' : '⚡'}</b><span>${esc(lvl.short.replace(/^\S+\s/, ''))}</span></div>
      </div>
      <dl class="truth" style="margin-top:12px">
        <div class="truth-row"><dt>🛣 Revêtement</dt><dd>${esc(w.surface)}</dd></div>
        <div class="truth-row"><dt>🪑 Bancs sur le trajet</dt><dd>${triBadge(w.benches ? 'oui' : 'non')}</dd></div>
        <div class="truth-row"><dt>🚻 Toilettes PMR sur le trajet</dt><dd>${triBadge(w.wc ? 'oui' : 'non')}</dd></div>
        <div class="truth-row"><dt>🅿️ Place PMR la plus proche</dt><dd>${esc(p.label || 'Non renseignée')}</dd></div>
      </dl>
      ${p.lat ? `<p><a class="btn btn-ghost btn-block" href="${esc(gpsUrl(p.lat, p.lon, `Parking PMR — ${w.title}`, p.label || w.city))}" target="_blank" rel="noopener">🅿️ GPS PMR vers le parking<span class="sr-only"> (nouvel onglet)</span></a></p>` : ''}
      <div id="mini-map" class="map-mini" role="img" aria-label="Carte du parcours ${esc(w.title)}"></div>
      ${walkExtrasHtml(w)}
      ${confirmHtml(w)}
    </section>
    ${w.description ? `<section class="sheet-section"><h3>À savoir</h3><p>${esc(w.description)}</p></section>` : ''}
  </div>`;
}


/* =====================================================================
   12. FICHES BALADES ENRICHIES
   Profil altimétrique (IGN) · export GPX · hors-ligne des favoris · obstacles temporaires
   ===================================================================== */
const OBSTACLE_DAYS = 7;
const OBSTACLE_TYPES = {
  arbre: '🌳 Arbre tombé', travaux: '🚧 Travaux', boue: '💧 Boue / flaque / inondation',
  vehicule: '🚗 Véhicule ou objet qui bloque', degradation: '🕳 Revêtement abîmé', autre: '⚠️ Autre obstacle',
};

// ---- IndexedDB minimal : les tracés des balades favorites restent disponibles sans réseau ----
const IDB = {
  db: null,
  open() {
    this.db ??= new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB indisponible'));
      const r = indexedDB.open('roule-et-sors', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return this.db;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  },
  get(k) { return this.run('readonly', (st) => st.get(k)).catch(() => undefined); },
  set(k, v) { return this.run('readwrite', (st) => st.put(v, k)).catch(() => undefined); },
  del(k) { return this.run('readwrite', (st) => st.delete(k)).catch(() => undefined); },
};

// ---- Tracé d'une balade, quelle que soit sa source ----
async function fetchWalkLines(w) {
  if (w.source === 'osm-trail') return (await trailDetails(w)).lines;
  if (w.source === 'geotrek') {
    const f = await (await fetch(`${w.gtApi}/trek/${w.gtId}/?language=fr&format=geojson&fields=id`)).json();
    const g = f.geometry || f.features?.[0]?.geometry;
    const raw = g?.type === 'MultiLineString' ? g.coordinates : g?.type === 'LineString' ? [g.coordinates] : [];
    return raw.map((l) => l.map((c) => [c[1], c[0]]));
  }
  return w.route?.length > 1 ? [w.route] : [];
}

async function walkData(w) {
  const off = await IDB.get(`walk:${w.id}`);
  if (off?.lines?.length) return { ...off, offline: true };
  return { lines: await fetchWalkLines(w) };
}

const dm = (a, b) => metres({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });

// OSM renvoie les tronçons dans le désordre : on les met bout à bout (sens compris).
// Un trou de plus de 60 m est marqué par null (interruption du tracé).
function chainLines(lines) {
  const segs = lines.filter((l) => l.length > 1).map((l) => l.slice()).sort((a, b) => b.length - a.length);
  if (!segs.length) return [];
  const path = segs.shift();
  while (segs.length) {
    const head = path[0], tail = path[path.length - 1];
    let best = null;
    segs.forEach((sg, i) => {
      for (const c of [[dm(tail, sg[0]), i, 'tail', false], [dm(tail, sg[sg.length - 1]), i, 'tail', true],
        [dm(head, sg[sg.length - 1]), i, 'head', false], [dm(head, sg[0]), i, 'head', true]]) {
        if (!best || c[0] < best[0]) best = c;
      }
    });
    const [d, i, end, rev] = best;
    let sg = segs.splice(i, 1)[0];
    if (rev) sg = sg.reverse();
    if (end === 'tail') path.push(...(d > 60 ? [null, ...sg] : sg.slice(1)));
    else path.unshift(...(d > 60 ? [...sg, null] : sg.slice(0, -1)));
  }
  return path;
}

// Points régulièrement espacés (≥ 25 m, 160 au plus) le long du tracé
function resample(path, n = 160) {
  let total = 0;
  for (let i = 1; i < path.length; i++) if (path[i] && path[i - 1]) total += dm(path[i - 1], path[i]);
  if (!total) return [];
  const step = Math.max(25, total / (n - 1));
  const pts = [];
  let d = 0, next = 0, gap = false;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (!p) { gap = true; continue; }
    const prev = path[i - 1];
    if (!prev) { pts.push({ lat: p[0], lon: p[1], d, gap }); gap = false; next = d + step; continue; }
    const seg = dm(prev, p);
    while (next <= d + seg) {
      const t = seg ? (next - d) / seg : 0;
      pts.push({ lat: prev[0] + (p[0] - prev[0]) * t, lon: prev[1] + (p[1] - prev[1]) * t, d: next, gap: false });
      next += step;
    }
    d += seg;
  }
  const last = [...path].reverse().find(Boolean);
  if (pts.length && d - pts[pts.length - 1].d > 5) pts.push({ lat: last[0], lon: last[1], d, gap: false });
  return pts;
}

async function ignElevations(pts) {
  const z = [];
  for (let i = 0; i < pts.length; i += 150) {
    const c = pts.slice(i, i + 150);
    const q = `lon=${c.map((p) => p.lon.toFixed(6)).join('|')}&lat=${c.map((p) => p.lat.toFixed(6)).join('|')}`;
    const j = await (await fetch(`https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json?${q}&resource=ign_rge_alti_wld&zonly=true`)).json();
    z.push(...(j.elevations || []).map(Number));
  }
  return z;
}

async function buildProfile(lines) {
  const path = chainLines(lines);
  const pts = resample(path);
  if (pts.length < 2) return null;
  const z = await ignElevations(pts);
  if (z.length !== pts.length) return null;
  return { pts: pts.map((p, i) => ({ ...p, z: z[i] > -100 ? z[i] : null })) };
}

function profileStats(prof) {
  const pts = prof.pts;
  let max = 0, climb = 0, descent = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    b.slope = null;
    if (b.gap || a.z == null || b.z == null) continue;
    const dd = b.d - a.d;
    if (dd < 20) continue;
    const dz = b.z - a.z;
    b.slope = Math.abs(dz) / dd * 100;
    max = Math.max(max, b.slope);
    if (dz > 0) climb += dz; else descent -= dz;
  }
  const zs = pts.map((p) => p.z).filter((v) => v != null);
  return { max, climb, descent, min: Math.min(...zs), top: Math.max(...zs), km: pts[pts.length - 1].d / 1000 };
}

const slopeCls = (sl) => (sl == null ? 'gap' : sl > 8 ? 'no' : sl > 5 ? 'warn' : 'ok');
const km2 = (m) => (m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',');

// ---- Mini-profil des cartes de balades (SVG inline, sans librairie) ----
// Après un premier calcul IGN dans la fiche, le profil est résumé en ≤ 48 points [distance m, altitude m, pente max %]
// et gardé en localStorage (80 balades au plus) : la liste montre ensuite d'un coup d'œil où sont les pentes raides.
const MINI_KEY = 'rs:minis';
function saveMiniProfile(id, prof) {
  const pts = prof.pts.filter((p) => p.z != null);
  if (pts.length < 2) return;
  const n = Math.min(48, pts.length), out = [];
  for (let k = 0; k < n; k++) {
    const i0 = Math.floor(k * (pts.length - 1) / n), i1 = Math.max(i0 + 1, Math.floor((k + 1) * (pts.length - 1) / n));
    let sl = 0;
    for (let i = i0 + 1; i <= i1; i++) sl = Math.max(sl, pts[i].slope || 0);
    out.push([Math.round(pts[i1].d), Math.round(pts[i1].z), Math.round(sl * 10) / 10]);
  }
  out.unshift([Math.round(pts[0].d), Math.round(pts[0].z), 0]);
  const all = ls.get(MINI_KEY, {});
  delete all[id]; all[id] = out; // le plus récent en dernier
  const keys = Object.keys(all);
  keys.slice(0, Math.max(0, keys.length - 80)).forEach((k) => delete all[k]);
  ls.set(MINI_KEY, all);
}
function miniProfileSvg(id) {
  const m = ls.get(MINI_KEY, {})[id];
  if (!m || m.length < 2) return '';
  const W = 120, H = 30, d0 = m[0][0], d1 = m[m.length - 1][0] || 1;
  const zs = m.map((p) => p[1]), zmin = Math.min(...zs), zmax = Math.max(...zs), span = Math.max(zmax - zmin, 15); // 15 m mini : le plat reste plat
  const x = (d) => ((d - d0) / (d1 - d0 || 1) * W).toFixed(1);
  const y = (z) => (H - 2 - (z - zmin) / span * (H - 4)).toFixed(1);
  const area = `M0 ${H} ${m.map((p) => `L${x(p[0])} ${y(p[1])}`).join(' ')} L${W} ${H} Z`;
  const segs = m.slice(1).map((p, i) => `<line class="mp-${slopeCls(p[2])}" x1="${x(m[i][0])}" y1="${y(m[i][1])}" x2="${x(p[0])}" y2="${y(p[1])}"/>`).join('');
  const maxSl = Math.max(...m.map((p) => p[2]));
  const steep = m.filter((p) => p[2] > 8).length;
  return `<svg class="mini-profile" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
    aria-label="Profil : pente max ${Math.round(maxSl)} %, dénivelé ${zmax - zmin} m${steep ? `, ${steep} passage${steep > 1 ? 's' : ''} raide${steep > 1 ? 's' : ''} (plus de 8 %)` : ''}">
    <path class="mp-area" d="${area}"/>${segs}</svg>`;
}

// ---- Profil altimétrique interactif (SVG maison, aucune bibliothèque) ----
function renderProfile(prof) {
  const box = $('#profile');
  if (!box) return;
  const st = prof.stats || (prof.stats = profileStats(prof));
  const pts = prof.pts, D = pts[pts.length - 1].d || 1;
  const lo = Math.floor(st.min - 3), hi = Math.ceil(st.top + 3);
  let geo = null;
  const draw = () => {
    const W = Math.max(260, box.clientWidth || 320), H = 160, pl = 46, pr = 10, pt = 12, pb = 26;
    const x = (d) => pl + (d / D) * (W - pl - pr);
    const y = (z) => pt + (1 - (z - lo) / (hi - lo || 1)) * (H - pt - pb);
    geo = { x, pl, pr, W };
    const ok = pts.filter((p) => p.z != null);
    const area = `M${x(ok[0].d)},${H - pb} ${ok.map((p) => `L${x(p.d).toFixed(1)},${y(p.z).toFixed(1)}`).join(' ')} L${x(ok[ok.length - 1].d)},${H - pb}Z`;
    let lines = '';
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (a.z == null || b.z == null) continue;
      lines += `<line class="ps ${b.gap ? 'gap' : slopeCls(b.slope)}" x1="${x(a.d).toFixed(1)}" y1="${y(a.z).toFixed(1)}" x2="${x(b.d).toFixed(1)}" y2="${y(b.z).toFixed(1)}"/>`;
    }
    box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Profil altimétrique : altitude de ${Math.round(st.min)} à ${Math.round(st.top)} mètres, dénivelé positif ${Math.round(st.climb)} mètres, pente maximale ${Math.round(st.max)} pour cent">
      <line class="pax" x1="${pl}" y1="${H - pb}" x2="${W - pr}" y2="${H - pb}"/>
      <path d="${area}" class="parea"/>${lines}
      <text class="ptxt" x="${pl - 6}" y="${y(hi) + 4}" text-anchor="end">${hi} m</text>
      <text class="ptxt" x="${pl - 6}" y="${H - pb}" text-anchor="end">${lo} m</text>
      <text class="ptxt" x="${pl}" y="${H - 6}">0 km</text>
      <text class="ptxt" x="${W - pr}" y="${H - 6}" text-anchor="end">${km2(D)} km</text>
      <line id="pcur" class="pcur" x1="-20" x2="-20" y1="${pt}" y2="${H - pb}"/>
    </svg>`;
  };
  draw();
  state.profileRO?.disconnect();
  state.profileRO = new ResizeObserver(() => { draw(); show(+$('#profile-range').value); });
  state.profileRO.observe(box);

  const range = $('#profile-range');
  range.max = String(pts.length - 1);
  range.value = '0';
  range.hidden = false;
  function show(i) {
    const p = pts[i];
    if (!p || !geo) return;
    const c = $('#pcur');
    if (c) { const X = geo.x(p.d); c.setAttribute('x1', X); c.setAttribute('x2', X); }
    $('#profile-read').textContent = `${km2(p.d)} km · ${p.z != null ? `${Math.round(p.z)} m` : 'altitude inconnue'}${p.slope != null ? ` · pente ${Math.round(p.slope)} %${p.slope > 8 ? ' (forte)' : p.slope > 5 ? ' (soutenue)' : ''}` : ''}`;
    if (state.miniMap && typeof L !== 'undefined') {
      state.profileMarker ??= L.circleMarker([p.lat, p.lon], { radius: 9, color: '#000', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(state.miniMap);
      state.profileMarker.setLatLng([p.lat, p.lon]);
    }
  }
  range.oninput = () => show(+range.value);
  const pick = (ev) => {
    if (!geo) return;
    const r = box.getBoundingClientRect();
    const d = ((ev.clientX - r.left - geo.pl) / (r.width - geo.pl - geo.pr)) * D;
    let bi = 0;
    pts.forEach((p, i) => { if (Math.abs(p.d - d) < Math.abs(pts[bi].d - d)) bi = i; });
    range.value = String(bi);
    show(bi);
  };
  box.onpointerdown = pick;
  box.onpointermove = (ev) => { if (ev.pointerType === 'mouse' || ev.buttons) pick(ev); };
  // Repère les passages les plus pentus pour la lecture d'écran
  const steep = pts.filter((p) => p.slope > 8).length;
  $('#profile-sum').textContent = `Pente max ${Math.round(st.max)} % · dénivelé +${Math.round(st.climb)} m / −${Math.round(st.descent)} m`
    + (steep ? ` · ${steep} passage${steep > 1 ? 's' : ''} à plus de 8 % (en rouge)` : ' · aucun passage à plus de 8 %');
}

// ---- Export GPX (généré dans le navigateur) ----
function gpxString(w, lines, prof) {
  const x = (v) => String(v ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  const path = chainLines(lines);
  const segs = [];
  let cur = [];
  for (const p of path) { if (!p) { if (cur.length > 1) segs.push(cur); cur = []; } else cur.push(p); }
  if (cur.length > 1) segs.push(cur);
  // Altitude : celle du point de profil le plus proche en distance parcourue
  const pp = prof?.pts || [];
  let d = 0, k = 0, prev = null;
  const ele = (p) => {
    if (prev) d += dm(prev, p);
    prev = p;
    while (k < pp.length - 1 && Math.abs(pp[k + 1].d - d) <= Math.abs(pp[k].d - d)) k++;
    return pp[k]?.z != null ? `<ele>${pp[k].z.toFixed(1)}</ele>` : '';
  };
  const url = `${location.origin}${location.pathname}#walk/${encodeURIComponent(w.id)}`;
  const lvl = (LEVELS[w.level] || {}).label || '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Roule &amp; Sors" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${x(w.title)}</name>
    <desc>${x(`${lvl} · ${w.surface || ''}${prof?.stats ? ` · pente max ${Math.round(prof.stats.max)} %` : ''}`)}</desc>
    <link href="${x(url)}"><text>Fiche Roule &amp; Sors</text></link>
    <time>${new Date().toISOString()}</time>
  </metadata>
  <wpt lat="${(+w.lat).toFixed(6)}" lon="${(+w.lon).toFixed(6)}"><name>${x(w.source === 'osm-trail' ? 'Accès le plus proche' : 'Départ')}</name></wpt>
  <trk>
    <name>${x(w.title)}</name>
    <type>accessible</type>
${segs.map((sg) => `    <trkseg>\n${sg.map((p) => `      <trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}">${ele(p)}</trkpt>`).join('\n')}\n    </trkseg>`).join('\n')}
  </trk>
</gpx>
`;
}

function downloadFile(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function downloadGpx(w) {
  let data = state.walkData?.id === w.id ? state.walkData : null;
  try {
    if (!data?.lines?.length) data = { id: w.id, ...(await walkData(w)) };
  } catch { /* réseau */ }
  if (!data?.lines?.length) return toast('Tracé indisponible pour le moment');
  const slug = norm(w.title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'balade';
  downloadFile(`${slug}.gpx`, gpxString(w, data.lines, data.profile), 'application/gpx+xml');
  toast('📥 Fichier GPX téléchargé');
}

// ---- Hors-ligne : tracé + profil en IndexedDB, tuiles de carte en cache ----
// Respect de la politique d'usage des tuiles OSM : zooms 13 à 15 seulement, 150 tuiles au plus par balade.
function tilesFor(lines) {
  const all = lines.flat();
  if (!all.length) return [];
  const la = all.map((p) => p[0]), lo = all.map((p) => p[1]);
  const box = { n: Math.max(...la) + 0.003, s: Math.min(...la) - 0.003, e: Math.max(...lo) + 0.004, w: Math.min(...lo) - 0.004 };
  const tx = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
  const ty = (lat, z) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z); };
  const urls = [];
  for (const z of [13, 14, 15]) {
    const list = [];
    for (let x = tx(box.w, z); x <= tx(box.e, z); x++) {
      for (let y = ty(box.n, z); y <= ty(box.s, z); y++) list.push(`https://${'abc'[Math.abs(x + y) % 3]}.tile.openstreetmap.org/${z}/${x}/${y}.png`);
    }
    if (urls.length + list.length > 150) break;
    urls.push(...list);
  }
  return urls;
}

async function cacheTiles(urls) {
  if (!('caches' in window)) return 0;
  const c = await caches.open('rs-tiles-fav');
  let n = 0;
  for (let i = 0; i < urls.length; i += 4) {
    await Promise.all(urls.slice(i, i + 4).map(async (u) => {
      if (await c.match(u)) return;
      try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) { await c.put(u, r); n++; } } catch { /* tuile suivante */ }
    }));
  }
  return n;
}

async function saveWalkOffline(w) {
  const cur = state.walkData?.id === w.id ? state.walkData : null;
  const lines = cur?.lines?.length ? cur.lines : await fetchWalkLines(w);
  const profile = cur?.profile || (lines.length ? await buildProfile(lines).catch(() => null) : null);
  await IDB.set(`walk:${w.id}`, { lines, profile, savedAt: Date.now() });
  await cacheTiles(tilesFor(lines)).catch(() => 0);
}

async function showOfflineState(w) {
  const el = $('#offline-state');
  if (!el) return;
  const off = await IDB.get(`walk:${w.id}`);
  if (currentItem?.id !== w.id) return;
  el.textContent = off
    ? `📶 Disponible hors ligne (enregistrée le ${new Date(off.savedAt).toLocaleDateString('fr-FR')})`
    : Favs.has(w.id) ? '' : '⭐ Ajoutez-la aux favoris pour la consulter sans réseau';
}

// ---- Obstacles temporaires ----
const obstaclesFor = (id) => (state.obstacles || []).filter((o) => o.item_id === id && new Date(o.expires_at) > new Date());
const daysAgo = (iso) => { const d = Math.floor((Date.now() - new Date(iso)) / 864e5); return d <= 0 ? "aujourd'hui" : d === 1 ? 'hier' : `il y a ${d} jours`; };
const daysLeft = (iso) => Math.max(1, Math.ceil((new Date(iso) - Date.now()) / 864e5));

function obstaclesHtml(w) {
  const list = obstaclesFor(w.id);
  if (!list.length) return '<p class="help">Aucun obstacle signalé ces 7 derniers jours.</p>';
  return `<ul class="obstacles">${list.map((o) => `
    <li class="obstacle">
      <strong>${esc(OBSTACLE_TYPES[o.type] || OBSTACLE_TYPES.autre)}</strong>${o.note ? ` — ${esc(o.note)}` : ''}
      <span class="help">Signalé ${daysAgo(o.created_at)} · disparaît dans ${daysLeft(o.expires_at)} j${o.lat != null ? ' · 📍 position sur la carte' : ''}</span>
    </li>`).join('')}</ul>`;
}

function walkExtrasHtml(w) {
  return `
  <section class="sheet-section" aria-labelledby="prof-h">
    <h3 id="prof-h">Profil du parcours</h3>
    <div id="profile" class="profile"><p class="help">Calcul du profil (altimétrie IGN)…</p></div>
    <label for="profile-range" class="sr-only">Parcourir le profil, point par point</label>
    <input type="range" id="profile-range" class="profile-range" min="0" max="0" value="0" step="1" hidden>
    <p id="profile-read" class="profile-read" aria-live="polite"></p>
    <p id="profile-sum" class="help"></p>
    <p class="legend" aria-hidden="true"><span class="lg ok"></span> 5 % ou moins <span class="lg warn"></span> 5 à 8 % <span class="lg no"></span> plus de 8 % <span class="lg gap"></span> tracé interrompu</p>
    <div class="actions-row two">
      <button type="button" class="btn btn-ghost" data-act="gpx">📥 Télécharger GPX</button>
      <p id="offline-state" class="help" aria-live="polite"></p>
    </div>
  </section>
  <section class="sheet-section" aria-labelledby="obs-h">
    <h3 id="obs-h">Obstacles signalés</h3>
    <div id="obstacles">${obstaclesHtml(w)}</div>
    <details class="report">
      <summary class="btn btn-ghost">⚠️ Signaler un obstacle</summary>
      <form id="obstacle-form" class="form" novalidate>
        <fieldset class="field radios">
          <legend class="label">Type d'obstacle</legend>
          ${Object.entries(OBSTACLE_TYPES).map(([k, v]) => `<label><input type="radio" name="obs-type" value="${k}"> ${v}</label>`).join('')}
        </fieldset>
        <div class="field">
          <label for="obs-note" class="label">Précision (facultatif)</label>
          <input id="obs-note" maxlength="140" placeholder="Ex : juste après le pont">
        </div>
        <label class="check"><input type="checkbox" id="obs-here"> 📍 Je suis à l'endroit de l'obstacle (utiliser ma position)</label>
        <button type="submit" class="btn btn-primary btn-block">Envoyer le signalement</button>
        <p class="help">Visible par tous pendant ${OBSTACLE_DAYS} jours, puis effacé automatiquement.</p>
      </form>
    </details>
  </section>`;
}

async function onObstacleSubmit(ev) {
  ev.preventDefault();
  const w = currentItem;
  if (!w) return;
  const type = ev.target.querySelector('input[name="obs-type"]:checked')?.value;
  if (!type) { toast("Choisissez le type d'obstacle"); ev.target.querySelector('input[name="obs-type"]')?.focus(); return; }
  const btn = ev.target.querySelector('[type="submit"]');
  btn.disabled = true;
  let lat = null, lon = null;
  if ($('#obs-here').checked && 'geolocation' in navigator) {
    try {
      const pos = await new Promise((ok, ko) => navigator.geolocation.getCurrentPosition(ok, ko, { enableHighAccuracy: true, timeout: 10000 }));
      lat = +pos.coords.latitude.toFixed(6); lon = +pos.coords.longitude.toFixed(6);
    } catch { toast('Position indisponible : signalement sans position'); }
  }
  try {
    await Store.reportObstacle({ item_id: w.id, type, note: $('#obs-note').value.trim().slice(0, 140) || null, lat, lon });
    state.obstacles = await Store.obstacles();
    toast('⚠️ Merci ! Obstacle signalé pour 7 jours');
    $('#obstacles').innerHTML = obstaclesHtml(w);
    ev.target.closest('details').open = false;
    ev.target.reset();
    drawObstacleMarkers(w);
    renderWalks();
  } catch (err) {
    console.error(err);
    toast("Échec de l'envoi, réessayez");
  } finally { btn.disabled = false; }
}

function drawObstacleMarkers(w) {
  if (!state.miniMap || typeof L === 'undefined') return;
  state.obstacleLayer?.remove();
  state.obstacleLayer = L.layerGroup(obstaclesFor(w.id).filter((o) => o.lat != null)
    .map((o) => L.marker([o.lat, o.lon], { icon: pinIcon('⚠', 'warn'), keyboard: false }).bindTooltip(OBSTACLE_TYPES[o.type] || 'Obstacle'))).addTo(state.miniMap);
}

// ---- Fiche balade : carte, tracé, profil, hors-ligne (toutes sources) ----
async function setupWalkSheet(item) {
  state.profileRO?.disconnect();
  state.profileMarker = null;
  state.walkData = null;
  showOfflineState(item);
  Store.obstacles().then((o) => { state.obstacles = o; if (currentItem?.id === item.id && $('#obstacles')) { $('#obstacles').innerHTML = obstaclesHtml(item); drawObstacleMarkers(item); } }).catch(() => {});
  const dataP = walkData(item); // le tracé se télécharge pendant le chargement éventuel de Leaflet
  dataP.catch(() => {}); // erreur traitée plus bas (évite un avertissement « promesse rejetée non gérée »)
  if ($('#mini-map') && await ensureLeaflet() && currentItem?.id === item.id) {
    state.miniMap?.remove();
    state.miniMap = L.map('mini-map', { zoomControl: false, attributionControl: true, dragging: !L.Browser.mobile, scrollWheelZoom: false, keyboard: false })
      .setView([item.lat, item.lon], 14);
    tileLayer().addTo(state.miniMap);
    L.marker([item.lat, item.lon], { icon: pinIcon(item.emoji || '🌲'), keyboard: false })
      .bindTooltip(item.source === 'osm-trail' ? 'Accès le plus proche' : 'Départ').addTo(state.miniMap);
    if (item.parking?.lat) L.marker([item.parking.lat, item.parking.lon], { icon: pinIcon('P', 'parking'), keyboard: false }).addTo(state.miniMap);
    drawObstacleMarkers(item);
    setTimeout(() => state.miniMap?.invalidateSize(), 80);
  }
  const id = item.id;
  const noProfile = (msg) => {
    if ($('#profile')) $('#profile').innerHTML = `<p class="help">${msg}</p>`;
    if ($('#trail-slope')?.textContent === '…') $('#trail-slope').textContent = '—';
    if ($('#trail-climb')?.textContent === '…') $('#trail-climb').textContent = '—';
  };
  try {
    const data = await dataP;
    if (currentItem?.id !== id) return;
    state.walkData = { id, ...data };
    if (state.miniMap && data.lines.length) {
      const layer = L.featureGroup(data.lines.map((l) => L.polyline(l, { color: '#d4ff3a', weight: 5 }))).addTo(state.miniMap);
      state.miniMap.fitBounds(layer.getBounds(), { padding: [16, 16] });
    }
    if (!data.lines.length) return noProfile('Tracé non disponible pour cette balade.');
    const prof = data.profile || await buildProfile(data.lines).catch(() => null);
    if (currentItem?.id !== id) return;
    state.walkData.profile = prof;
    if (!prof) return noProfile('Profil indisponible (altimétrie IGN injoignable).');
    prof.stats = profileStats(prof);
    renderProfile(prof);
    saveMiniProfile(id, prof); renderWalks(); // mini-courbe sur la carte de la liste
    const st = prof.stats;
    if ($('#trail-slope')) $('#trail-slope').textContent = `${Math.round(st.max)} %`;
    if ($('#trail-climb')) $('#trail-climb').textContent = `${Math.round(st.climb)} m`;
    if (item.source === 'osm-trail') {
      ls.set(`rs:slope:${item.osmRel}`, st.max);
      const t = state.trails.find((x) => x.id === id);
      if (t) { t.slope = Math.round(st.max); t.level = slopeAdjust(t.evalLevel, st.max); renderWalks(); }
    }
    // Favori enregistré avant cette version : on complète la copie hors-ligne
    if (Favs.has(id) && !data.offline) saveWalkOffline(item).then(() => showOfflineState(item)).catch(() => {});
  } catch {
    if (currentItem?.id === id) noProfile('Tracé indisponible hors ligne. Ajoutez la balade aux favoris pour la garder sans réseau.');
  }
}

/* =====================================================================
   13. AGENDA × LIEUX : où se passe chaque sortie, et ce lieu est-il accessible ?
   Chaque événement OpenAgenda est rapproché d'un lieu OSM (même nom à moins de 1,5 km, ou à moins de 40 m).
   ===================================================================== */
let placeMemo = { arr: null, map: new Map() };
function placeForEvent(e) {
  if (!state.places.length) return null;
  // Recalcul quand la liste des lieux change (nouvelle ville, mise à jour OSM), même à nombre égal
  if (placeMemo.arr !== state.places) placeMemo = { arr: state.places, map: new Map() };
  if (placeMemo.map.has(e.id)) return placeMemo.map.get(e.id);
  const vn = norm(e.venue || '');
  const pos = Number.isFinite(+e.lat) && Number.isFinite(+e.lon) && e.lat !== null ? { lat: +e.lat, lon: +e.lon } : null;
  let best = null;
  for (const p of state.places) {
    const pn = norm(p.title);
    if (!pn) continue;
    const nameHit = vn.length > 3 && pn.length > 3 && (vn.includes(pn) || pn.includes(vn));
    const d = pos && Number.isFinite(p.lat) ? metres(pos, p) : Infinity;
    if ((nameHit && (d < 1500 || !pos)) || d < 40) {
      const score = (nameHit ? 0 : 5000) + (Number.isFinite(d) ? d : 1000);
      if (!best || score < best.score) best = { p, score };
    }
  }
  placeMemo.map.set(e.id, best?.p || null);
  return best?.p || null;
}

// 'verified' (confirmé en fauteuil par la communauté) | 'yes' | 'limited' | 'no' | null (lieu inconnu)
function venueAccess(e) {
  const p = placeForEvent(e);
  if (!p) return null;
  if (confirmCount(p) >= CONFIRMATIONS_FOR_COMMUNITY_BADGE) return 'verified';
  return ['yes', 'limited', 'no'].includes(p.wheelchair) ? p.wheelchair : 'unknown';
}

const eventAccessible = (e) => e.declaredMI || trustOf(e) === 'communaute' || ['verified', 'yes', 'limited'].includes(venueAccess(e));

function venueBadge(e) {
  const a = venueAccess(e);
  const b = {
    verified: ['trust-community', '🏅', 'Lieu vérifié en fauteuil'],
    yes: ['ok', '♿', 'Lieu accessible (OSM)'],
    limited: ['warn', '♿', 'Lieu partiellement accessible'],
    no: ['no', '⛔', 'Lieu non accessible (OSM)'],
  }[a];
  return b ? `<li><span class="badge ${b[0]}"><span aria-hidden="true">${b[1]}</span> ${b[2]}</span></li>` : '';
}

function venueLine(e) {
  const p = placeForEvent(e);
  if (!p) return '';
  const w = wheelOf(p);
  return `<p class="sheet-meta">🏛 Lieu : <a href="#place/${encodeURIComponent(p.id)}">${esc(p.title)}</a> · <span class="badge ${w.cls}">${w.ico} ${w.txt}</span>${confirmCount(p) ? ' · 🏅 vérifié en fauteuil' : ''}</p>`;
}

function eventsAtPlaceHtml(p) {
  const now = new Date();
  const list = state.events.filter((e) => (!e.end || e.end >= now) && placeForEvent(e)?.id === p.id).sort((a, b) => a.start - b.start).slice(0, 6);
  if (!list.length) return '';
  return `<section class="sheet-section" aria-labelledby="here-h"><h3 id="here-h">Prochaines sorties ici</h3>
    <ul class="verify-list">${list.map((e) => `<li><a href="#event/${encodeURIComponent(e.id)}"><span><strong>${esc(e.title)}</strong>
      <small>${esc(fmtDay.format(e.start))} · ${esc(fmtTime.format(e.start))}</small></span><span aria-hidden="true">›</span></a></li>`).join('')}</ul></section>`;
}


/* =====================================================================
   FILTRES UNIFIÉS DE L'ONGLET SORTIES (Agenda + Bars & salles)
   Un seul jeu de filtres (state.sf + state.styles + state.pcat) traduit vers les deux vues :
   - Agenda : state.filters (tonight / weekend / day / venue / verified / companion / favorites)
   - Bars & salles : state.pDay, pNight (une date choisie = lieux qui ont une soirée ce jour-là), pAccess, pVerified, pFav
   ===================================================================== */
function startOfDay(d = new Date()) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function sfDay(sf) {
  const t = startOfDay();
  if (sf.when === 'tomorrow') { t.setDate(t.getDate() + 1); return t; }
  // Week-end : samedi qui vient, ou aujourd'hui si on est samedi ou dimanche (même week-end que l'agenda)
  if (sf.when === 'weekend') { if (t.getDay() !== 0) t.setDate(t.getDate() + (6 - t.getDay())); return t; }
  if (sf.when === 'date' && sf.date) return startOfDay(sf.date);
  return t;
}

function applySortiesFilters({ keepDate = false } = {}) {
  const sf = state.sf;
  const f = new Set();
  if (sf.when === 'tonight') f.add('tonight');
  if (sf.when === 'weekend') f.add('weekend');
  if (sf.when === 'tomorrow' || sf.when === 'date') f.add('day');
  if (sf.access) f.add('venue');
  if (sf.verified) f.add('verified');
  if (sf.companion) f.add('companion');
  if (sf.fav) f.add('favorites');
  state.filters = f;
  state.pDay = sfDay(sf);
  state.pNight = sf.when !== 'all';
  state.pAccess = sf.access; state.pVerified = sf.verified; state.pFav = sf.fav;
  syncSortiesUi({ keepDate });
  renderEvents(); renderPlaces();
  updateDock();
}

function syncSortiesUi({ keepDate = false } = {}) {
  const sf = state.sf;
  const press = (sel, on) => $$(sel).forEach((b) => b.setAttribute('aria-pressed', String(on(b))));
  press('[data-sf]', (b) => (b.dataset.sf === 'tonight' ? sf.when === 'tonight' : Boolean(sf[b.dataset.sf])));
  press('[data-when]', (b) => b.dataset.when === sf.when);
  press('.chip[data-style]', (b) => (b.dataset.style === 'all' ? !state.styles.size : state.styles.has(b.dataset.style)));
  press('.chip[data-pcat]', (b) => b.dataset.pcat === state.pcat);
  const d = state.pDay;
  if (!keepDate) $('#sf-date').value = sf.when === 'date' ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
  updateMoreCount();
}

// Filtres actifs : total (dock mobile) et ceux rangés dans « Plus de filtres » (pastille du résumé)
function sortiesFilterCount({ drawerOnly = false } = {}) {
  const sf = state.sf, places = state.sub === 'places';
  const quick = (sf.when === 'tonight') + sf.access + sf.verified;
  const drawer = (sf.when !== 'all' && sf.when !== 'tonight') + state.styles.size + sf.fav
    + (!places && sf.companion) + (places && state.pcat !== 'all');
  return drawerOnly ? drawer : quick + drawer;
}
function updateMoreCount() {
  const el = $('#more-count');
  if (!el) return;
  const n = sortiesFilterCount({ drawerOnly: true });
  el.textContent = String(n); el.hidden = !n;
}

function setupSortiesFilters() {
  const sf = state.sf;
  $$('[data-sf]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.sf;
    if (k === 'tonight') sf.when = sf.when === 'tonight' ? 'all' : 'tonight';
    else sf[k] = !sf[k];
    applySortiesFilters();
  }));
  $$('[data-when]').forEach((b) => b.addEventListener('click', () => { sf.when = b.dataset.when; applySortiesFilters(); }));
  $('#sf-date').min = new Date().toISOString().slice(0, 10);
  // [Accessibilité clavier] « change » part à chaque chiffre tapé (année « 2 », « 20 », « 202 »…) : on attend une date
  // complète et on ne réécrit pas le champ pendant la saisie, sinon la date est impossible à taper au clavier.
  $('#sf-date').addEventListener('change', (e) => {
    const { value, validity } = e.target;
    if (validity.badInput || validity.rangeUnderflow) return; // saisie en cours
    const [y, m, d] = value.split('-').map(Number);
    if (y) { sf.when = 'date'; sf.date = new Date(y, m - 1, d); } else if (sf.when === 'date') sf.when = 'all';
    applySortiesFilters({ keepDate: true });
  });
  $('#sf-date').addEventListener('blur', (e) => {
    const { badInput, rangeUnderflow } = e.target.validity;
    if (!badInput && !rangeUnderflow) return;
    toast(rangeUnderflow ? 'Date déjà passée : choisissez une date à partir d\'aujourd\'hui' : 'Date incomplète : saisissez le jour, le mois et l\'année');
    syncSortiesUi(); // le champ réaffiche le filtre réellement appliqué
  });
  $$('.chip[data-style]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.style;
    if (id === 'all') state.styles.clear();
    else state.styles.has(id) ? state.styles.delete(id) : state.styles.add(id);
    applySortiesFilters();
  }));
  $$('.chip[data-pcat]').forEach((b) => b.addEventListener('click', () => { state.pcat = b.dataset.pcat; applySortiesFilters(); }));
  $('#sf-reset').addEventListener('click', () => {
    Object.assign(sf, { when: 'all', date: null, access: false, verified: false, companion: false, fav: false });
    state.styles.clear(); state.pcat = 'all';
    applySortiesFilters();
  });
  syncSortiesUi();
}

/* =====================================================================
   14. ERGONOMIE « UNE MAIN » : tiroir de filtres qui monte du bas (mobile)
   Sur petit écran, les filtres de l'onglet courant quittent le haut de la page et s'ouvrent
   dans un tiroir à portée de pouce, via la barre « Filtres » posée au-dessus des onglets.
   Les éléments sont déplacés (pas copiés) : leurs écouteurs et leur état restent intacts.
   ===================================================================== */
function activeFilterBox() {
  if (!$('#panel-sorties').hidden) return $('#panel-sorties [data-filters="sorties"]');
  if (!$('#panel-balades').hidden) return $('#panel-balades [data-filters="balades"]');
  if (!$('#panel-restos').hidden) return $('#panel-restos [data-filters="restos"]');
  return null;
}

function activeFilterCount() {
  if (!$('#panel-balades').hidden) return (state.equip !== 'all') + state.walkFavOnly;
  if (!$('#panel-restos').hidden) return (state.rType !== 'all') + (state.rLevel !== 'all') + (state.rAccess !== 'all') + state.rFlags.size + (state.rCuisine !== 'all') + Boolean(state.rQuery);
  return sortiesFilterCount();
}

function updateDock() {
  const dock = $('#dock');
  if (!dock) return;
  const box = activeFilterBox();
  dock.hidden = !box;
  if (!box) return;
  const n = activeFilterCount();
  $('#dock-count').textContent = n ? String(n) : '';
  $('#dock-count').hidden = !n;
  $('#dock-filters').setAttribute('aria-label', `Filtres${n ? ` (${n} actif${n > 1 ? 's' : ''})` : ''}`);
  // Bouton Liste / Carte du dock : seulement là où une carte existe
  const mapBtn = !$('#panel-balades').hidden ? $('#view-map') : !$('#panel-restos').hidden ? $('#rview-map')
    : !$('#places-view').hidden && !$('#panel-sorties').hidden ? $('#pview-map') : null;
  $('#dock-view').hidden = !mapBtn;
  if (mapBtn) {
    const onMap = mapBtn.getAttribute('aria-pressed') === 'true';
    $('#dock-view').textContent = onMap ? '☰ Liste' : '🗺️ Carte';
  }
}

function setupFilterSheet() {
  const dlg = $('#fsheet'), body = $('#fsheet-body');
  let moved = null, home = null, wasOpen = null;
  const open = () => {
    const box = activeFilterBox();
    if (!box) return;
    home = document.createComment('filtres');
    box.before(home);
    body.append(box);
    moved = box;
    if (box.tagName === 'DETAILS') { wasOpen = box.open; box.open = true; } // « Plus de filtres » toujours déplié dans le tiroir
    dlg.showModal();
    box.querySelector('button, input, select')?.focus();
  };
  dlg.addEventListener('close', () => {
    if (moved && home) {
      if (wasOpen !== null) { moved.open = wasOpen; wasOpen = null; }
      home.replaceWith(moved); moved = null; home = null;
    }
    updateDock();
    $('#dock-filters').focus();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  $('#fsheet-done').addEventListener('click', () => dlg.close());
  $('#dock-filters').addEventListener('click', open);
  $('#dock-view').addEventListener('click', () => {
    const list = !$('#panel-balades').hidden ? ['#view-list', '#view-map'] : !$('#panel-restos').hidden ? ['#rview-list', '#rview-map'] : ['#pview-list', '#pview-map'];
    const onMap = $(list[1]).getAttribute('aria-pressed') === 'true';
    $(onMap ? list[0] : list[1]).click();
    updateDock();
  });
  // Le compteur suit chaque changement de filtre, d'onglet ou de vue
  document.addEventListener('click', (e) => { if (e.target.closest('.chip, [role="tab"], #sub-agenda, #sub-places, .view-toggle button')) setTimeout(updateDock, 0); });
  document.addEventListener('change', (e) => { if (e.target.name === 'equip' || e.target.closest?.('[data-filters="restos"]')) updateDock(); });
  document.addEventListener('input', (e) => { if (e.target.id === 'r-search') updateDock(); });
  window.addEventListener('hashchange', () => setTimeout(updateDock, 0));
  // Dans le tiroir, le compteur du bouton « Voir les résultats » reflète la liste à jour
  const countOf = () => (!$('#panel-balades').hidden ? $('#walks-count') : !$('#panel-restos').hidden ? $('#restos-count')
    : !$('#places-view').hidden ? $('#places-count') : $('#events-count'))?.textContent || '';
  new MutationObserver(() => { $('#fsheet-done').textContent = `Voir les résultats${countOf() ? ` · ${countOf().split(' · ')[0]}` : ''}`; })
    .observe($('#main'), { subtree: true, characterData: true, childList: true });
  updateDock();
}
let currentItem = null;
let lastFocus = null;

/* Modale « Voulez-vous lancer l'itinéraire … dans GPS PMR ? »
   Proposée une fois à l'ouverture d'une fiche géolocalisée (depuis la liste ou la carte).
   Pas proposée : pendant la vérification d'une fiche (onglet Proposer), lors d'un simple
   rafraîchissement de la fiche. « Oui » ouvre GPS PMR dans un NOUVEL onglet : la fiche reste ouverte ici. */
let gpsAskedId = null;
let gpsAskDest = null;

function maybeAskGps(item) {
  const d = destFor(item);
  if (!d?.ok || currentTab === 'proposer' || gpsAskedId === item.id) return;
  gpsAskedId = item.id;
  gpsAskDest = d;
  $('#gps-ask-name').textContent = d.name;
  const addr = $('#gps-ask-addr');
  addr.textContent = d.addr && d.addr !== d.name ? `📍 ${d.addr}` : '';
  addr.hidden = !addr.textContent;
  const pk = $('#gps-ask-parking');
  pk.textContent = d.parking ? `🅿️ ${d.parking.split('|').pop()}${d.parking.includes('|') ? ' — repéré sur la carte de GPS PMR' : ''}` : '';
  pk.hidden = !d.parking;
  $('#gps-ask-profile').value = state.equip;
  $('#ga-from-gps').checked = true; $('#ga-addr-wrap').hidden = true; $('#ga-addr-err').hidden = true;
  $('#ga-addr').value = ls.get('rs:lastFrom', '');
  const ask = $('#gps-ask');
  if (!ask.open) ask.showModal();
  $('#gps-ask-yes').focus();
}

function setEquip(v) {
  state.equip = v; ls.set('rs:equip', v);
  $$('input[name="equip"]').forEach((r) => { r.checked = r.value === v; });
  if ($('#gps-ask-profile')) $('#gps-ask-profile').value = v;
  if ($('#r-profile')) $('#r-profile').value = v;
}
// Le bouton GPS de la fiche ouverte suit le profil choisi
function refreshGpsLinks() {
  if (!currentItem) return;
  const d = destFor(currentItem);
  $$('#sheet a[data-gps]').forEach((a) => { a.href = gpsUrl(d.lat, d.lon, d.name, d.addr, d.parking); });
}

/* ---- Géocodage d'une adresse de départ (Géoplateforme IGN, base adresse nationale) ---- */
async function geocodeAddress(q) {
  try {
    const j = await fetchJson(`https://data.geopf.fr/geocodage/search?${new URLSearchParams({ q, limit: '1' })}`, 8000);
    const f = j.features?.[0];
    if (!f || (f.properties?.score ?? 0) < 0.4) return null;
    return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], label: f.properties.label };
  } catch { return null; }
}
let gaTimer, gaResolveTimer, gaResolved = { q: '', from: null };
function resolveSoon(q) {
  clearTimeout(gaResolveTimer);
  gaResolveTimer = setTimeout(async () => { const from = await geocodeAddress(q); if ($('#ga-addr').value.trim() === q) gaResolved = { q, from }; }, 500);
}
function setupGpsFrom() {
  const sync = () => {
    const addr = $('#ga-from-addr').checked;
    $('#ga-addr-wrap').hidden = !addr;
    $('#ga-addr-err').hidden = true;
    if (addr) { $('#ga-addr').focus(); const q = $('#ga-addr').value.trim(); if (q.length >= 4) resolveSoon(q); }
  };
  $$('input[name="ga-from"]').forEach((r) => r.addEventListener('change', sync));
  $('#ga-addr').addEventListener('input', (e) => {
    $('#ga-addr-err').hidden = true;
    $('#ga-addr-err').textContent = 'Saisissez une adresse de départ (rue et ville).';
    clearTimeout(gaTimer);
    const q = e.target.value.trim();
    if (q.length < 4) return;
    resolveSoon(q);
    gaTimer = setTimeout(async () => { // suggestions d'adresses (liste native, accessible au clavier)
      try {
        const j = await fetchJson(`https://data.geopf.fr/geocodage/completion/?${new URLSearchParams({ text: q, maximumResponses: '5', type: 'StreetAddress' })}`, 6000);
        $('#ga-addr-list').innerHTML = (j.results || []).map((r) => `<option value="${esc(r.fulltext)}"></option>`).join('');
      } catch { /* hors ligne : saisie libre */ }
    }, 300);
  });
}

async function gpsAskYes() {
  const d = gpsAskDest;
  if (!d) return;
  let from = 'gps';
  if ($('#ga-from-addr')?.checked) {
    const q = $('#ga-addr').value.trim();
    if (q.length < 3) { $('#ga-addr-err').hidden = false; $('#ga-addr').focus(); return; }
    // Adresse déjà géocodée pendant la saisie : ouverture immédiate (sinon le navigateur peut bloquer le nouvel onglet)
    from = gaResolved.q === q ? gaResolved.from : await geocodeAddress(q);
    if (!from) { $('#ga-addr-err').hidden = false; $('#ga-addr-err').textContent = 'Adresse introuvable : précisez la rue et la ville.'; $('#ga-addr').focus(); return; }
    ls.set('rs:lastFrom', from.label);
  }
  const url = gpsUrl(d.lat, d.lon, d.name, d.addr, d.parking, from);
  $('#gps-ask').close();
  // (pas d'option « noopener » ici : avec elle, window.open renvoie toujours null et on ne saurait pas si l'onglet s'est ouvert)
  const w = window.open(url, '_blank');
  if (w) { try { w.opener = null; } catch {} } // sécurité équivalente à rel="noopener"
  else location.href = url; // nouvel onglet bloqué par le navigateur : on ouvre ici plutôt que de ne rien faire
}

function gpsAskNo() {
  $('#gps-ask').close();
}

function openSheet(item) {
  if (!item) { toast('Fiche introuvable'); return; }
  currentItem = item;
  const k = kindOf(item);
  const isWalk = k === 'walk';
  $('#sheet-content').innerHTML = item.lite ? liteSheet(item)
    : k === 'walk' ? walkSheet(item) : k === 'place' ? placeSheet(item) : k === 'resto' ? restoSheet(item) : eventSheet(item);
  const dlg = $('#sheet');
  if (!dlg.open) { lastFocus = document.activeElement; dlg.showModal(); }
  $('#sheet-title').focus();
  maybeAskGps(item);

  if (isWalk && !item.lite) setupWalkSheet(item);
}

let sheetFromLink = false; // true = fiche ouverte depuis un onglet par un lien #event/… (voir bind → hashchange)
function closeSheet() {
  const dlg = $('#sheet');
  if (dlg.open) dlg.close();
}

async function onSheetAction(act) {
  const item = currentItem;
  if (!item) return;
  if (act === 'close') return closeSheet();

  if (act === 'fav') {
    const on = Favs.toggle({ ...item, kind: kindOf(item) });
    toast(on ? '⭐ Ajouté aux favoris' : 'Retiré des favoris');
    const b = $('[data-act="fav"]');
    b.setAttribute('aria-pressed', String(on));
    b.textContent = `⭐ ${on ? 'Favori' : 'Favoris'}`;
    renderEvents(); renderWalks(); renderPlaces(); renderRestos();
    if (kindOf(item) === 'walk') {
      if (on) {
        $('#offline-state') && ($('#offline-state').textContent = '⏳ Enregistrement pour le hors-ligne…');
        saveWalkOffline(item)
          .then(() => { toast('📶 Balade disponible hors ligne'); if (currentItem?.id === item.id) showOfflineState(item); })
          .catch(() => toast('Hors-ligne : tracé indisponible pour le moment'));
      } else {
        IDB.del(`walk:${item.id}`).then(() => { if (currentItem?.id === item.id) showOfflineState(item); });
      }
    }
  }

  if (act === 'gpx') return downloadGpx(item);
  if (act === 'obs-zoom') return;

  if (act === 'share') {
    const type = kindOf(item);
    const url = `${location.origin}${location.pathname}#${type}/${encodeURIComponent(item.id)}`;
    const text = `♿ ${item.title} — fiche accessibilité sur Roule & Sors`;
    try {
      if (navigator.share) await navigator.share({ title: item.title, text, url });
      else { await navigator.clipboard.writeText(url); toast('🔗 Lien copié'); }
    } catch (err) {
      if (err?.name !== 'AbortError') { try { await navigator.clipboard.writeText(url); toast('🔗 Lien copié'); } catch { prompt('Copiez ce lien :', url); } }
    }
  }

  if (act === 'avis') return openAvis(item);
  if (act === 'lists') return openListPicker(item);
  if (act === 'load-around') { // fiche allégée d'une liste partagée : on charge les restaurants autour du lieu
    state.rCenter = { lat: item.lat, lon: item.lon };
    $('#r-near').setAttribute('aria-pressed', 'true');
    showTab('restos');
    await loadRestos();
    const full = state.restos.find((r) => r.id === item.id);
    return full ? openSheet(full) : toast('Fiche introuvable autour de ce lieu');
  }
  if (act === 'confirm') {
    if (Store.hasVoted(item.id)) return toast('Vous avez déjà confirmé cette fiche');
    try {
      await Store.confirm(item.id);
      state.confirmations = await Store.confirmations();
      toast('✅ Merci ! Confirmation enregistrée');
      openSheet(item); // rafraîchit la fiche
      renderEvents(); renderWalks(); renderPlaces(); renderRestos(); renderVerify();
    } catch (err) {
      console.error(err);
      toast('Échec de l\'enregistrement, réessayez');
    }
  }
}

/* ---------------------------------------------------------------------
   12. ONGLET PROPOSER / VÉRIFIER
   --------------------------------------------------------------------- */
function setMode(m) {
  $('#mode-add').setAttribute('aria-pressed', String(m === 'add'));
  $('#mode-verify').setAttribute('aria-pressed', String(m === 'verify'));
  $('#add-form').hidden = m !== 'add';
  $('#verify-view').hidden = m !== 'verify';
  if (m === 'verify') renderVerify();
}

function setKind(kind) {
  $('#event-fields').hidden = kind !== 'event';
  $('#walk-fields').hidden = kind !== 'walk';
}

function renderVerify() {
  const q = norm($('#verify-search')?.value);
  const items = [...state.events.map((e) => ({ ...e, _t: 'event' })), ...allWalks().map((w) => ({ ...w, _t: 'walk' })), ...state.places.map((p) => ({ ...p, _t: 'place' }))]
    .filter((i) => !q || norm(`${i.title} ${i.venue || ''} ${i.city || ''}`).includes(q));
  $('#verify-list').innerHTML = items.length
    ? items.map((i) => `
      <li><a href="#${i._t}/${encodeURIComponent(i.id)}">
        <span>${i._t === 'walk' ? '🌲' : i._t === 'place' ? (PCATS[i.pcat] || PCATS.salle).emoji : (CATS[i.category] || CATS.autre).emoji} <strong>${esc(i.title)}</strong>
          <small>${esc(i.venue || i.city || '')} · ${confirmCount(i)} confirmation${confirmCount(i) > 1 ? 's' : ''}</small></span>
        <span aria-hidden="true">${Store.hasVoted(i.id) ? '✔' : '›'}</span>
      </a></li>`).join('')
    : '<li class="empty">Aucune fiche trouvée.</li>';
}

async function geocode(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=fr&q=${encodeURIComponent(q)}`);
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lon: +j[0].lon } : null;
}

function showErrors(form, errors) {
  const box = $('#form-errors');
  $$('[aria-invalid]', form).forEach((el) => el.removeAttribute('aria-invalid'));
  if (!errors.length) { box.hidden = true; return; }
  errors.forEach(([name]) => form.elements[name]?.setAttribute('aria-invalid', 'true'));
  box.innerHTML = `<strong>${errors.length} champ${errors.length > 1 ? 's' : ''} à corriger :</strong><ul>${errors.map(([n, m]) => `<li><a href="#" data-focus="${esc(n)}">${esc(m)}</a></li>`).join('')}</ul>`;
  box.hidden = false;
  box.focus();
}

/* ---- Anti-doublon : fiches existantes de la même ville au nom proche (saisie en temps réel) ---- */
const DUP_STOP = new Set(['le', 'la', 'les', 'l', 'de', 'du', 'des', 'd', 'et', 'a', 'au', 'aux', 'bar', 'restaurant', 'resto', 'cafe', 'salle', 'balade', 'concert', 'soiree']);
const dupTokens = (t) => norm(t).replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 1 && !DUP_STOP.has(w));
function duplicateCandidates(title, city, kind = 'event') {
  const q = norm(title).replace(/[^a-z0-9]+/g, ' ').trim();
  const qt = dupTokens(title);
  if (q.length < 3 || !qt.length) return [];
  const sameCity = (it) => !it.city || !city || norm(it.city) === norm(city);
  // Même type de fiche : une soirée « Concert au Chabada » n'est pas un doublon du lieu « Le Chabada »
  const pool = kind === 'walk' ? allWalks() : [...state.userItems.filter((i) => i.kind === 'event'), ...state.events];
  const seen = new Set(), out = [];
  for (const it of pool) {
    if (!it?.title || seen.has(it.id) || !sameCity(it)) continue;
    const t = norm(it.title).replace(/[^a-z0-9]+/g, ' ').trim();
    const tt = dupTokens(it.title);
    const common = qt.filter((w) => tt.includes(w)).length;
    const score = t === q ? 3 : (t.includes(q) || (q.includes(t) && t.length > 3)) ? 2 : common && common >= Math.min(qt.length, tt.length) ? 1 : 0;
    if (score) { seen.add(it.id); out.push({ it, score }); }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.it);
}
let dupList = [];
function renderDuplicates() {
  const box = $('#dup-alert');
  if (!box) return;
  const kind = $('#add-form input[name="kind"]:checked')?.value || 'event';
  dupList = duplicateCandidates($('#f-title').value, $('#f-city').value || state.city, kind);
  box.hidden = !dupList.length;
  if (!dupList.length) { box.innerHTML = ''; return; }
  const kindLabel = { event: 'sortie', walk: 'balade', place: 'lieu', resto: 'restaurant' };
  box.innerHTML = `<p><strong>⚠️ Ce lieu existe déjà ?</strong></p><ul>${dupList.map((it) => {
    const k = kindOf(it);
    return `<li><span>${esc(it.title)} <small>(${kindLabel[k] || 'fiche'}${it.city ? ` · ${esc(it.city)}` : ''})</small></span>
      <a class="btn btn-ghost" href="#${k}/${encodeURIComponent(it.id)}">Vérifier la fiche existante</a></li>`;
  }).join('')}</ul>
    <label class="check"><input type="checkbox" id="dup-ok"> Ce n'est pas le même lieu, je publie ma fiche</label>`;
}

async function onSubmit(ev) {
  ev.preventDefault();
  const form = ev.target;
  const fd = new FormData(form);
  const kind = fd.get('kind');
  const v = (k) => String(fd.get(k) ?? '').trim();
  const errors = [];

  if (!v('title')) errors.push(['title', 'Indiquez un nom']);
  if (!v('city')) errors.push(['city', 'Indiquez une ville']);
  if (kind === 'event' && !v('date')) errors.push(['date', 'Indiquez la date et l\'heure']);
  if (kind === 'event' && v('ticket') && !ticketUrl(v('ticket'))) errors.push(['ticket', 'Le lien billetterie doit être une adresse web complète (https://…)']);
  if (kind === 'walk' && !(+v('distance') > 0)) errors.push(['distance', 'Indiquez la distance en km']);
  if (kind === 'walk' && v('slope') === '') errors.push(['slope', 'Indiquez la pente maximale']);
  renderDuplicates();
  if (dupList.length && !$('#dup-ok')?.checked) errors.push(['title', 'Une fiche au nom proche existe déjà : vérifiez-la, ou cochez « Ce n\'est pas le même lieu »']);
  showErrors(form, errors);
  if (errors.length) return;

  const btn = form.querySelector('[type="submit"]');
  btn.disabled = true; btn.textContent = 'Publication…';

  try {
    let lat = parseFloat(v('lat')), lon = parseFloat(v('lon'));
    if (!Number.isFinite(lat) && (v('address') || v('venue'))) {
      const g = await geocode([v('venue'), v('address'), v('city')].filter(Boolean).join(', ')).catch(() => null);
      if (g) ({ lat, lon } = g);
    }
    const common = {
      title: v('title').slice(0, 120), city: v('city').slice(0, 80), venue: v('venue'), address: v('address'),
      lat: Number.isFinite(lat) ? lat : null, lon: Number.isFinite(lon) ? lon : null,
      description: v('description').slice(0, 800), trustBase: 'communaute', createdAt: new Date().toISOString(),
    };
    const data = kind === 'event'
      ? { ...common, category: v('category') || 'autre', start: new Date(v('date')).toISOString(), price: v('price').slice(0, 60), ticketUrl: ticketUrl(v('ticket')),
          pmr: { stage: v('stage') || 'averifier', toilets: v('toilets') || 'averifier', companionFree: fd.get('companion') === 'on' ? true : null },
          practical: { ambiance: AMBIANCES[v('ambiance')] ? v('ambiance') : null, pmrBooking: fd.get('pmr_booking') === 'on' ? true : null } }
      : { ...common, distance: +v('distance'), slope: +v('slope'), surface: v('surface'), level: v('level'),
          benches: fd.get('benches') === 'on', wc: fd.get('wc') === 'on',
          parking: { label: v('parking') || 'Non renseignée' } };

    const id = await Store.addItem(kind, data);
    if (fd.get('tested') === 'on') await Store.confirm(id);

    state.userItems = await Store.listItems();
    state.confirmations = await Store.confirmations();
    form.reset(); renderDuplicates();
    $('#f-city').value = state.city;
    setKind('event');
    $('#coords-status').textContent = 'La position sert au bouton « Y aller avec GPS PMR ».';
    toast('🎉 Fiche publiée, merci !');

    if (kind === 'event') {
      if (norm(data.city) !== norm(state.city)) { state.city = data.city; ls.set('rs:city', state.city); }
      await loadEvents();
      location.hash = `#event/${encodeURIComponent(id)}`;
    } else {
      renderWalks();
      location.hash = `#walk/${encodeURIComponent(id)}`;
    }
  } catch (err) {
    console.error(err);
    toast('Échec de la publication, réessayez');
  } finally {
    btn.disabled = false; btn.textContent = 'Publier la fiche';
  }
}

/* ---------------------------------------------------------------------
   13. ONGLETS + ROUTAGE PAR HASH (#sorties, #balades, #proposer, #event/ID, #walk/ID)
   --------------------------------------------------------------------- */
const TABS = ['sorties', 'balades', 'restos', 'proposer'];

let currentTab = 'sorties';
function showTab(name) {
  currentTab = name;
  for (const t of TABS) {
    const tab = $(`#tab-${t}`);
    const on = t === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`#panel-${t}`).hidden = !on;
  }
  if (name === 'balades' && state.trailsStatus === 'idle') loadTrails();
  if (name === 'balades' && state.view === 'map') renderWalksMap();
  if (name === 'restos' && state.restosStatus === 'idle') loadRestos();
  if (name === 'restos' && state.rView === 'map') renderRestosMap();
  if (name === 'proposer' && !$('#verify-view').hidden) renderVerify();
}

function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const [kind, ...rest] = h.split('/');
  const id = rest.join('/');
  // Une fiche s'ouvre par-dessus l'onglet courant (on reste sur « Proposer » si on vérifie une fiche)
  if (kind === 'event' && id) { if (currentTab !== 'proposer') showTab('sorties'); openWhenReady(id, 'feedStatus', () => {}); return; }
  if (kind === 'walk' && id) { if (currentTab !== 'proposer') showTab('balades'); openWhenReady(id, 'trailsStatus', () => loadTrails()); return; }
  if (kind === 'place' && id) { if (currentTab !== 'proposer') { showTab('sorties'); setSub('places'); } openWhenReady(id, 'placesStatus', () => loadPlaces()); return; }
  if (kind === 'resto' && id) { if (currentTab !== 'proposer') showTab('restos'); openWhenReady(id, 'restosFull', () => loadRestos()); return; }
  if (kind === 'listes') { showTab('restos'); openMyLists(); return; }
  if (kind === 'liste' && id) {
    const shared = parseSharedList(id);
    if (!shared) { toast('Lien de liste invalide'); return; }
    shared.items.forEach((it) => { if (!findItem(it.id)) sharedItems.set(it.id, it); });
    showTab('restos'); openMyLists(shared); return;
  }
  closeSheet();
  if (TABS.includes(kind)) showTab(kind);
}

// Lien partagé (#place/…, #walk/…, #resto/…) ouvert à froid : la liste n'est pas encore chargée.
// On attend son chargement avant d'ouvrir la fiche (avant : « Fiche introuvable »).
async function openWhenReady(id, statusKey, loader) {
  let item = findItem(id);
  if (!item) {
    // showTab/setSub ont peut-être déjà lancé le chargement : on l'attend au lieu d'en relancer un second
    if (state[statusKey] === 'idle' || state[statusKey] === 'error') loader();
    for (let i = 0; i < 240 && state[statusKey] === 'loading' && !findItem(id); i++) await new Promise((r) => setTimeout(r, 250));
    item = findItem(id);
  }
  if (decodeURIComponent(location.hash.slice(1)).endsWith(id)) openSheet(item);
}

/* ---------------------------------------------------------------------
   14. THÈME
   --------------------------------------------------------------------- */
const THEMES = [
  { id: 'dark', icon: '🌙', label: 'sombre', color: '#0b0b10' },
  { id: 'light', icon: '☀️', label: 'clair', color: '#f6f6f9' },
  { id: 'contrast', icon: '◐', label: 'contraste élevé', color: '#000000' },
  { id: 'sun', icon: '🔆', label: 'plein soleil (lisibilité maximale en extérieur)', color: '#ffffff' },
];
function applyTheme(id) {
  const t = THEMES.find((x) => x.id === id) || THEMES[0];
  document.documentElement.dataset.theme = t.id;
  $('#theme-icon').textContent = t.icon;
  $('#theme-btn').setAttribute('aria-label', `Changer de thème (actuel : ${t.label})`);
  $('meta[name="theme-color"]').setAttribute('content', t.color);
  ls.set('rs:theme', t.id);
}

/* ---------------------------------------------------------------------
   15. INITIALISATION
   --------------------------------------------------------------------- */
function bind() {
  // Thème
  $('#theme-btn').addEventListener('click', () => {
    const i = THEMES.findIndex((t) => t.id === document.documentElement.dataset.theme);
    applyTheme(THEMES[(i + 1) % THEMES.length].id);
    toast(`Thème ${THEMES[(i + 1) % THEMES.length].label}`);
  });

  // Liens d'évitement : déplacent le focus sans toucher à l'adresse (#main faisait perdre l'onglet au rechargement)
  $$('.skip-link').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    (a.hash === '#main' ? $('#main') : $('[role="tab"][aria-selected="true"]')).focus();
  }));

  // Onglets : clic + flèches clavier (pattern ARIA Tabs)
  $$('[role="tab"]').forEach((tab, i, all) => {
    tab.addEventListener('click', () => { location.hash = `#${tab.dataset.tab}`; });
    tab.addEventListener('keydown', (e) => {
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % all.length;
      if (e.key === 'ArrowLeft') j = (i - 1 + all.length) % all.length;
      if (e.key === 'Home') j = 0;
      if (e.key === 'End') j = all.length - 1;
      if (j !== null) { e.preventDefault(); all[j].focus(); location.hash = `#${all[j].dataset.tab}`; }
    });
  });

  // Ville
  $('#city-form').addEventListener('submit', (e) => { e.preventDefault(); setCity($('#city-input').value); });
  $('#geo-btn').addEventListener('click', geolocateCity);

  // Restaurants
  $$('.chip[data-rtype]').forEach((chip) => chip.addEventListener('click', () => {
    state.rType = chip.dataset.rtype;
    $$('.chip[data-rtype]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    renderRestos();
  }));
  $$('.chip[data-rlevel]').forEach((chip) => chip.addEventListener('click', () => {
    state.rLevel = chip.dataset.rlevel;
    $$('.chip[data-rlevel]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    renderRestos();
  }));
  $$('.chip[data-rflag]').forEach((chip) => chip.addEventListener('click', () => {
    const f = chip.dataset.rflag;
    state.rFlags.has(f) ? state.rFlags.delete(f) : state.rFlags.add(f);
    chip.setAttribute('aria-pressed', String(state.rFlags.has(f)));
    renderRestos();
  }));
  $$('.chip[data-raccess]').forEach((chip) => chip.addEventListener('click', () => {
    state.rAccess = chip.dataset.raccess;
    $$('.chip[data-raccess]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    renderRestos();
  }));
  $('#r-cuisine').addEventListener('change', (e) => { state.rCuisine = e.target.value; renderRestos(); });
  $('#r-sort').addEventListener('change', (e) => { state.rSort = e.target.value; renderRestos(); });
  $('#r-radius').value = String(state.rRadius);
  $('#r-radius').addEventListener('change', (e) => { state.rRadius = +e.target.value; ls.set('rs:rRadius', state.rRadius); loadRestos(); });
  let rTimer;
  $('#r-search').addEventListener('input', (e) => { clearTimeout(rTimer); rTimer = setTimeout(() => { state.rQuery = e.target.value; renderRestos(); }, 250); });
  $('#r-near').addEventListener('click', restoNear);
  $('#r-urgent').addEventListener('click', restoUrgent);
  $('#r-urgent-city')?.addEventListener('click', urgentFromCity);
  document.addEventListener('visibilitychange', urgentResume);
  setupLists();
  $('#r-profile').value = state.equip;
  $('#r-profile').addEventListener('change', (e) => { setEquip(e.target.value); renderWalks(); renderRestos(); if (state.rUrgent) urgentReport(false); });
  $('#rview-list').addEventListener('click', () => setRestosView('list'));
  $('#rview-map').addEventListener('click', () => setRestosView('map'));

  // Sous-onglets Agenda / Bars & salles
  $('#sub-agenda').addEventListener('click', () => setSub('agenda'));
  $('#sub-places').addEventListener('click', () => setSub('places'));
  setupSortiesFilters();
  $('#pview-list').addEventListener('click', () => setPlacesView('list'));
  $('#pview-map').addEventListener('click', () => setPlacesView('map'));

  setupCityAutocomplete();

  // Balades
  $$('input[name="equip"]').forEach((r) => {
    r.checked = r.value === state.equip;
    r.addEventListener('change', () => { setEquip(r.value); renderWalks(); });
  });
  setupGpsFrom();
  $('#gps-ask-profile').addEventListener('change', (e) => { setEquip(e.target.value); renderWalks(); refreshGpsLinks(); });
  $('#view-list').addEventListener('click', () => setView('list'));
  $('#view-map').addEventListener('click', () => setView('map'));
  $('#trails-radius').value = String(state.trailsRadius);
  $('#trails-radius').addEventListener('change', (e) => { state.trailsRadius = +e.target.value; ls.set('rs:trailsRadius', state.trailsRadius); loadTrails(); });
  $('#trails-change-city').addEventListener('click', () => { location.hash = '#sorties'; setTimeout(() => $('#city-input').focus(), 60); });
  $('#walk-fav-filter').addEventListener('click', (e) => {
    state.walkFavOnly = !state.walkFavOnly;
    e.currentTarget.setAttribute('aria-pressed', String(state.walkFavOnly));
    renderWalks();
  });

  // Fiche
  const dlg = $('#sheet');
  $('#sheet-close').addEventListener('click', closeSheet);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeSheet(); }); // clic sur le fond
  dlg.addEventListener('close', () => {
    gpsAskedId = null;
    if ($('#gps-ask').open) $('#gps-ask').close();
    state.miniMap?.remove(); state.miniMap = null;
    // [Maintenance Android] si la fiche a été ouverte par un lien (entrée ajoutée à l'historique), on revient en arrière :
    // le bouton « Retour » physique/gestuel ne tombe plus sur une entrée en double (il fallait appuyer 2 fois pour quitter).
    if (/^#(event|walk|place)\//.test(location.hash)) {
      if (sheetFromLink) { sheetFromLink = false; history.back(); } else history.replaceState(null, '', `#${currentTab}`);
    }
    restoreCardFocus(lastFocus);
  });
  // Modale « lancer l'itinéraire dans GPS PMR ? »
  const ask = $('#gps-ask');
  $('#gps-ask-yes').addEventListener('click', gpsAskYes);
  $('#gps-ask-no').addEventListener('click', gpsAskNo);
  ask.addEventListener('click', (e) => { if (e.target === ask) gpsAskNo(); }); // clic sur le fond = « Non »
  // Échap ne ferme que cette question : Chrome peut sinon regrouper les deux fenêtres et fermer aussi la fiche
  ask.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); gpsAskNo(); } });
  ask.addEventListener('close', () => { if ($('#sheet').open) $('#sheet-title')?.focus(); }); // Échap = « Non »
  $('#sheet-content').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) onSheetAction(b.dataset.act);
  });
  $('#sheet-content').addEventListener('submit', (e) => { if (e.target.id === 'obstacle-form') onObstacleSubmit(e); });
  setupFilterSheet();

  // Proposer / Vérifier
  $('#mode-add').addEventListener('click', () => setMode('add'));
  $('#mode-verify').addEventListener('click', () => setMode('verify'));
  $$('input[name="kind"]').forEach((r) => r.addEventListener('change', () => setKind(r.value)));
  $('#verify-search').addEventListener('input', renderVerify);
  $('#add-form').addEventListener('submit', onSubmit);
  $('#avis-form').addEventListener('submit', onAvisSubmit);
  $('#avis-cancel').addEventListener('click', () => $('#avis').close());
  $('#avis-form').elements.commentaire.addEventListener('input', (e) => { $('#avis-left').textContent = String(280 - e.target.value.length); });
  $('#avis').addEventListener('close', () => { if (currentItem) $('#sheet [data-act="avis"]')?.focus(); });
  let dupTimer;
  const dupSoon = () => { clearTimeout(dupTimer); dupTimer = setTimeout(renderDuplicates, 200); };
  $('#f-title').addEventListener('input', dupSoon);
  $('#f-city').addEventListener('input', dupSoon);
  $$('#add-form input[name="kind"]').forEach((r) => r.addEventListener('change', dupSoon));
  $('#form-errors').addEventListener('click', (e) => {
    const a = e.target.closest('[data-focus]');
    if (a) { e.preventDefault(); $('#add-form').elements[a.dataset.focus]?.focus(); }
  });
  $('#f-geo').addEventListener('click', () => {
    if (!('geolocation' in navigator)) return toast('Géolocalisation indisponible');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const f = $('#add-form');
      f.elements.lat.value = coords.latitude; f.elements.lon.value = coords.longitude;
      $('#coords-status').textContent = `📍 Position enregistrée (${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}).`;
    }, () => toast('Position refusée ou indisponible'), { enableHighAccuracy: true, timeout: 10000 });
  });

  window.addEventListener('hashchange', (e) => {
    const fiche = /^#(event|walk|place)\//;
    let oldHash = ''; try { oldHash = new URL(e.oldURL).hash; } catch { /* ancien navigateur */ }
    sheetFromLink = fiche.test(location.hash) && !fiche.test(oldHash);
    route();
  });
}

function setupPWA() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('SW', e)));
  }
  let deferred;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); deferred = e;
    $('#install-btn').hidden = false;
  });
  $('#install-btn').addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null; $('#install-btn').hidden = true;
  });
}

async function init() {
  const prefersContrast = window.matchMedia?.('(prefers-contrast: more)').matches;
  applyTheme(ls.get('rs:theme', prefersContrast ? 'contrast' : 'dark'));
  bind();
  setupPWA();

  $('#city-input').value = state.city;
  $('#f-city').value = state.city;

  await Store.init();
  $('#storage-note').textContent = Store.backend === 'supabase'
    ? '🌍 Les fiches sont partagées avec toute la communauté.'
    : '📱 Les fiches sont enregistrées sur cet appareil (partage global possible via Supabase).';

  // Démarrage en parallèle : l'agenda OpenAgenda n'attend plus les fiches de la communauté (Supabase),
  // qui sont fusionnées dès leur arrivée. Avant, l'agenda partait seulement après Supabase (≈ 4 s).
  state.feedStatus = 'loading';
  if (!location.hash) history.replaceState(null, '', '#sorties');
  route(); // l'onglet demandé s'affiche tout de suite
  const community = Promise.all([Store.listItems(), Store.confirmations()])
    .then(([items, conf]) => { state.userItems = items; state.confirmations = conf; })
    .catch((e) => console.warn('[Supabase]', e));
  const events = loadEvents();
  community.then(() => {
    if (state.baseEvents) { state.events = composeEvents(); renderEvents(); }
    renderWalks(); renderPlaces(); renderRestos();
  });
  Promise.all([community, events]).finally(() => { state.feedStatus = 'ok'; });
  loadAvis().then(() => renderRestos());
  Store.obstacles().then((o) => { state.obstacles = o; renderWalks(); }).catch(() => {});
  renderWalks();
}

init();
