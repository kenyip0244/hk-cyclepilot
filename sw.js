/**
 * HK CyclePilot Service Worker (v4)
 * - Network-First for same-origin app shell (index.html, css, js) so updates apply immediately on refresh
 * - Automatically purges all old caches on activate
 * - Cache-First for MapLibre / Turf CDN & Stale-While-Revalidate for OpenFreeMap tiles
 */

const CACHE_NAME = 'hk-cyclepilot-v13';
const RUNTIME_CACHE = 'hk-cyclepilot-v13-runtime';

const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=13',
  './js/voice.js',
  './js/routing.js',
  './js/map.js',
  './js/app.js?v=13',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js',
  'https://cdn.jsdelivr.net/npm/@turf/turf@7/turf.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          STATIC_ASSETS.map((url) =>
            cache.add(url).catch((err) => {
              console.warn('[SW] Failed to precache:', url, err);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;

  // Same-origin HTML/CSS/JS/manifest: Network-First so new deployments take effect immediately
  if (request.mode === 'navigate' || isSameOrigin) {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, clone));
          }
          return res;
        })
        .catch(() => caches.match(request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  // External static libs (MapLibre, Turf): Cache-First
  if (url.hostname === 'unpkg.com' || url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(
      caches.match(request).then((cached) => {
        const net = fetch(request)
          .then((res) => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(request, clone));
            }
            return res;
          })
          .catch(() => cached);
        return cached || net;
      })
    );
    return;
  }

  // Map tiles (OpenFreeMap) & Government GeoJSON: Stale-While-Revalidate
  if (
    url.hostname.includes('tiles.openfreemap.org') ||
    url.hostname.includes('portal.csdi.gov.hk') ||
    url.hostname.includes('static.data.gov.hk')
  ) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          const net = fetch(request)
            .then((res) => {
              if (res && res.status === 200) {
                cache.put(request, res.clone());
              }
              return res;
            })
            .catch(() => cached);
          return cached || net;
        })
      )
    );
  }
});
