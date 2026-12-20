const APP_CACHE = 'transit-sim-v58';
const TILE_CACHE = 'transit-map-tiles-v9';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/style.css',
  './js/config.js',
  './js/storage.js',
  './js/grid.js',
  './js/osm.js',
  './js/router.js',
  './js/demand.js',
  './js/feedback.js',
  './js/fleet.js',
  './js/depot.js',
  './js/schedule.js',
  './js/simulation.js',
  './js/renderer.js',
  './js/ui.js',
  './js/main.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== APP_CACHE && k !== TILE_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw new Error('Offline and not cached');
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cache-First for MapLibre CDN, OpenFreeMap vector tiles/styles/fonts, and preloaded city JSONs
  if (
    url.hostname.includes('tiles.openfreemap.org') ||
    url.hostname.includes('unpkg.com') ||
    url.pathname.includes('/data/')
  ) {
    event.respondWith(cacheFirst(request, TILE_CACHE));
    return;
  }

  // Network-First for local app shell files so updates take effect immediately while working offline
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(request, APP_CACHE));
  }
});
