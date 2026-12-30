/**
 * Clear Path Ledger Service Worker (sw.js)
 * ----------------------------------------
 * Caches every modular app asset so Clear Path Ledger works 100% offline on
 * Android and desktop once visited once.
 *
 * Strategy:
 *   - App code (HTML, CSS, JS) -> Network-First with cache fallback so updates
 *     arrive immediately when online while staying fully usable offline.
 *   - Static assets (manifest, SVG icon) -> Cache-First with background refresh.
 */
const CACHE_NAME = 'ledger-v62';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './js/utils.js',
  './js/db.js',
  './js/budget.js',
  './js/csv.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isNav = event.request.mode === 'navigate';
  const isAppCode =
    isNav ||
    (event.request.headers.get('accept') || '').includes('text/html') ||
    /\.(html|css|js)$/i.test(url.pathname);

  const cacheIfValid = (request, response) => {
    if (response && response.status === 200 && response.type === 'basic') {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
    }
    return response;
  };

  if (isAppCode) {
    event.respondWith(
      fetch(event.request)
        .then((response) => cacheIfValid(event.request, response))
        .catch(() =>
          caches.match(event.request).then((c) => {
            if (c) return c;
            if (isNav) return caches.match('./index.html');
            return new Response('', { status: 503, statusText: 'Offline' });
          })
        )
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => cacheIfValid(event.request, response))
        .catch(() => cached || new Response('', { status: 503, statusText: 'Offline' }));
      return cached || networkFetch;
    })
  );
});
