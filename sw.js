/* Roule & Sors — service worker
   - Coquille de l'app en cache (fonctionne hors-ligne)
   - Tuiles OpenStreetMap : cache au fil de l'eau (limité)
   - APIs (OpenAgenda, Nominatim, Supabase) : réseau uniquement
   Pensez à incrémenter VERSION à chaque mise en ligne. */
const VERSION = 'rs-v17';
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
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
];
const TILE_CACHE = 'rs-tiles';
const MAX_TILES = 300;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trimTiles() {
  const c = await caches.open(TILE_CACHE);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Tuiles de carte : cache d'abord
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(
      caches.open(TILE_CACHE).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') { c.put(req, res.clone()); trimTiles(); }
        return res;
      })
    );
    return;
  }

  // Fichiers de l'app (même origine) : réseau d'abord, cache en secours
  // (le dossier /sono/ est une autre application : on ne s'en mêle pas)
  if (url.origin === self.location.origin && !url.pathname.includes('/sono/')) {
    e.respondWith(
      // cache: 'no-cache' = toujours revalider auprès de GitHub Pages (sinon le cache HTTP de 10 min sert l'ancienne version)
      fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }))
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return res; })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
    );
  }
  // Autres domaines (APIs) : comportement réseau normal
});
