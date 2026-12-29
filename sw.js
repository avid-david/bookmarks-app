// Keeps a copy of the page so it opens offline. Always prefers the network, so updates show at once.
const CACHE = 'bookmarks-app';
const FILES = ['./', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'src/app.js', 'src/model.js', 'src/merge.js', 'src/sync.js'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Only the app's own files. GitHub requests and the local test API are never stored here.
  if (e.request.method !== 'GET' || url.origin !== location.origin || /^\/(api|dev)\//.test(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) ?? (e.request.mode === 'navigate' ? cache.match('./') : Response.error());
    }
  })());
});
