// Keeps the screen's shell available if the page is reloaded while Wi-Fi is down.
// API calls are never cached: live data always comes from the server.
const CACHE = 'kds-shell-v4';
const SHELL = ['/kds/', '/kds/kds.js', '/err.js', '/kds/kds.css', '/manifest.json', '/icon.svg', '/icon-192.png', '/apple-touch-icon.png', '/socket.io/socket.io.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.search.includes('EIO=')) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && SHELL.includes(url.pathname)) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
