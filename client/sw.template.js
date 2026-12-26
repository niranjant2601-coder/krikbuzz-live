/* Krikbuzz Live Service Worker — App Shell & Public Static Assets Only */
const CACHE_PREFIX = 'krikbuzz-shell-';
const CACHE_VERSION = '__CACHE_VERSION__';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const PRECACHE_URLS = __PRECACHE_URLS__;

function isCacheableResponse(response) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') {
    return false;
  }
  const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();
  return !cacheControl.includes('no-store');
}

function shouldBypass(request, url) {
  // Never cache non-GET requests (POST, PUT, PATCH, DELETE, etc.)
  if (request.method !== 'GET') return true;
  // Only handle same-origin http/https requests
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.origin !== self.location.origin) return true;
  // Never cache API responses (auth, matches, predictions, chat, ask, admin, health)
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return true;
  // Never intercept WebSocket upgrade paths
  if (url.pathname === '/ws' || url.pathname.startsWith('/ws/')) return true;
  // Never cache the service worker script itself
  if (url.pathname === '/sw.js') return true;
  // Never cache requests carrying Authorization headers
  if (request.headers.has('authorization')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          PRECACHE_URLS.map((assetUrl) =>
            fetch(new Request(assetUrl, { cache: 'reload' })).then((response) => {
              if (isCacheableResponse(response)) {
                return cache.put(assetUrl, response);
              }
              return undefined;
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
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (shouldBypass(request, url)) {
    return;
  }

  // HTML navigations: Network-First so new deployments never stay stuck on stale HTML
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then((response) => {
          if (isCacheableResponse(response)) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match('/index.html', { ignoreVary: true })) ||
            (await cache.match('/', { ignoreVary: true })) ||
            Response.error()
          );
        })
    );
    return;
  }

  // Vite content-hashed assets (/assets/*): Cache-First for instant offline shell startup.
  // ignoreVary prevents mismatches when CORS/proxy middleware adds `Vary: Origin`
  // between install-time precaching and `<script type="module" crossorigin>` requests.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request, { ignoreVary: true }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (isCacheableResponse(response)) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
          }
          return response;
        });
      })
    );
    return;
  }

  // Other same-origin static files (manifest, icons): Network-First with cache fallback
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (isCacheableResponse(response)) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreVary: true });
        return cached || Response.error();
      })
  );
});
