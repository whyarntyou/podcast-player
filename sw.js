// Service worker: caches the app shell for offline use and keeps a small
// artwork cache. Audio and API requests are never handled here: downloaded
// episodes live in IndexedDB and are played from Blob URLs.
// Bump VERSION whenever you deploy changed files.
const VERSION = 'v1';
const SHELL = `shell-${VERSION}`;
const IMAGES = 'images-v1';
const MAX_IMAGES = 200;

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/api.js',
  './js/db.js',
  './js/settings.js',
  './js/icons.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== IMAGES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App shell: serve from cache, refresh in the background.
  if (url.origin === self.location.origin) {
    if (req.headers.has('range')) return;
    event.respondWith(staleWhileRevalidate(req));
    return;
  }

  // Cover art from any host: cache first.
  if (req.destination === 'image') {
    event.respondWith(cacheImage(req));
  }
});

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const key = req.mode === 'navigate' ? './index.html' : req;
  const cached = await cache.match(key, { ignoreSearch: true });
  const network = fetch(req)
    .then((res) => {
      if (res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    })
    .catch(() => null);
  return cached || (await network) || new Response('Offline', { status: 503 });
}

async function cacheImage(req) {
  const cache = await caches.open(IMAGES);
  const cached = await cache.match(req.url);
  if (cached) return cached;
  try {
    // Prefer a CORS response: opaque responses are heavily padded in the storage quota.
    let res = await fetch(req.url, { mode: 'cors', credentials: 'omit' }).catch(() => null);
    if (!res || !res.ok) res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await cache.put(req.url, res.clone());
      trimImages(cache);
    }
    return res;
  } catch {
    return new Response('', { status: 504 });
  }
}

async function trimImages(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_IMAGES; i++) await cache.delete(keys[i]);
}
