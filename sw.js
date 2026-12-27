/* Roule & Sors — service worker
   - Coquille de l'app en cache (fonctionne hors-ligne)
   - Tuiles OpenStreetMap : cache au fil de l'eau (limité)
   - APIs (OpenAgenda, acceslibre/data.gouv, Overpass, Supabase) : réseau uniquement
   Pensez à incrémenter VERSION à chaque mise en ligne. */
const VERSION = 'rs-v39'; // [Maintenance 2026-12-27] miroir Overpass VK (maps.vk.com), replis 100vh iOS, avis terrain en 100dvh (reprise des maintenances du 13 et du 20/12)
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './data/lieux-angers.json',
  './data/restos-angers.json',
  './data/oa-index.json', // [Maintenance] index villes → agendas : disponible hors ligne aussi
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
];
const TILE_CACHE = 'rs-tiles';
const MAX_TILES = 300;
// [Maintenance] réseau lent (« lie-fi » en 4G faible, métro) : au-delà de ce délai on sert la copie locale
// tout de suite, puis la réponse réseau met quand même le cache à jour pour la prochaine ouverture.
const NET_TIMEOUT_MS = 4000;

self.addEventListener('install', (e) => {
  // [Maintenance] un fichier manquant ne bloque plus toute l'installation (addAll échouait en bloc)
  e.waitUntil(caches.open(VERSION)
    .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE && k !== 'rs-tiles-fav').map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trimTiles() {
  const c = await caches.open(TILE_CACHE);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}

// Tuile vide transparente (1×1 PNG) renvoyée hors ligne : Leaflet affiche un fond neutre au lieu d'erreurs en console
const EMPTY_TILE = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='), (c) => c.charCodeAt(0));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Tuiles de carte : cache d'abord
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(
      caches.open(TILE_CACHE).then(async (c) => {
        // Tuiles des balades favorites (enregistrées par la page pour le hors-ligne) : jamais purgées
        const hit = (await c.match(req)) || (await caches.open('rs-tiles-fav').then((f) => f.match(req.url)).catch(() => null));
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res.ok || res.type === 'opaque') {
            // [Maintenance] écriture du cache protégée (quota iOS) et gardée en vie jusqu'à la fin
            e.waitUntil(c.put(req, res.clone()).then(trimTiles).catch(() => {}));
          }
          return res;
        } catch {
          return new Response(EMPTY_TILE, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
      })
    );
    return;
  }

  // Fichiers de l'app (même origine) : réseau d'abord, cache en secours
  // (le dossier /sono/ est une autre application : on ne s'en mêle pas)
  if (url.origin === self.location.origin && !url.pathname.includes('/sono/')) {
    // cache: 'no-cache' = toujours revalider auprès de GitHub Pages (sinon le cache HTTP de 10 min sert l'ancienne version)
    const network = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }))
      .then((res) => {
        if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {})); }
        return res;
      });
    const fromCache = () => caches.match(req, { ignoreSearch: true })
      .then((r) => r || (req.mode === 'navigate' ? caches.match('./index.html') : undefined));
    e.respondWith((async () => {
      // [Maintenance] course réseau / délai : réseau d'abord, mais copie locale au bout de NET_TIMEOUT_MS
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve(fromCache()), NET_TIMEOUT_MS); });
      try {
        const res = await Promise.race([network, late]);
        if (res) return res;            // réseau à l'heure, ou copie locale trouvée après le délai
        return await network;           // pas de copie locale : on attend le réseau
      } catch {
        return (await fromCache()) || Response.error();
      } finally { clearTimeout(timer); }
    })());
    network.catch(() => {}); // évite un rejet non géré quand la copie locale a déjà été servie
  }
  // Autres domaines (APIs) : comportement réseau normal
});
