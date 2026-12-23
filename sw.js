/**
 * Clear Path Ledger Service Worker (sw.js)
 * ----------------------------------------
 * A Service Worker is a small background script that sits between the browser
 * and the network. It lets Clear Path Ledger work 100% offline on Android and
 * desktop once you've visited it once.
 *
 * Bump CACHE_NAME whenever index.html or static assets change so old caches
 * are cleaned up automatically during the 'activate' step below.
 */
const CACHE_NAME = 'ledger-v13';
const ASSETS = ['./', './index.html', './manifest.json', './icon.svg'];

/**
 * 1. INSTALL: Runs once when the browser downloads a new version of sw.js.
 * We pre-cache the core app files so offline mode works immediately.
 * self.skipWaiting() activates the new worker right away instead of waiting
 * until every open tab of Clear Path Ledger is closed.
 */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

/**
 * 2. ACTIVATE: Runs when this service worker takes control.
 * Delete any older caches (e.g. 'ledger-v7') so we don't waste device storage,
 * then call clients.claim() so already-open tabs use the new worker immediately.
 */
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

/**
 * 3. FETCH: Intercepts every GET request made by the app.
 * We use two different caching strategies depending on the file type:
 *
 * - HTML pages -> Network-First (with cache fallback):
 *   Why? When you're online, we always want you to get the newest app update
 *   immediately instead of being stuck on a stale cached page. If you're
 *   offline, the .catch() serves the cached index.html seamlessly.
 *
 * - Static assets (icons, manifest) -> Cache-First with background refresh
 *   ("stale-while-revalidate"):
 *   Why? Instant load from local cache with zero network delay, while quietly
 *   updating the cache in the background when online.
 */
self.addEventListener('fetch', (event) => {
  // Only cache read-only GET requests (never POST/PUT/etc.)
  if (event.request.method !== 'GET') return;

  const isHtml =
    event.request.mode === 'navigate' ||
    (event.request.headers.get('accept') || '').includes('text/html');

  // Helper: only store valid same-origin HTTP 200 responses.
  // Checking response.type === 'basic' avoids caching opaque/third-party errors.
  const cacheIfValid = (request, response) => {
    if (response && response.status === 200 && response.type === 'basic') {
      const copy = response.clone(); // Responses can only be read once, so clone before caching
      caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
    }
    return response;
  };

  if (isHtml) {
    event.respondWith(
      fetch(event.request)
        .then((response) => cacheIfValid(event.request, response))
        .catch(() => caches.match(event.request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => cacheIfValid(event.request, response))
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
