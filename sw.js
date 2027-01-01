// Pit Log service worker.
// Cache-first app shell so the app opens instantly and offline. A new release installs in the
// background and waits; the page shows "New version available — Reload" (F-05).
// >>> Bump VERSION on every deploy. <<<
const VERSION = '0.5.0';
const CACHE = 'pitlog-v' + VERSION;
// Firebase SDK files never change for a given version: keep them so a signed-in app still opens its account offline.
const SDK_CACHE = 'pitlog-sdk-13.5.1';
const SDK_URL = new URL('./vendor/firebase-13.5.1.js', self.location).href; // loaded only once someone signs in, then kept
const SHELL = ['./', './index.html', './app.css', './firebase-config.js', './core.js', './sync.js', './app.js', './manifest.webmanifest',
  './icons/app-32.png', './icons/app-180.png', './icons/app-192.png', './icons/app-512.png', './icons/app.svg'];

self.addEventListener('install', e => {
  // Fetch fresh copies (bypass HTTP cache) so the new cache never holds stale files.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
  // No skipWaiting here: the page decides when to switch.
});
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('pitlog-') && k !== CACHE && k !== SDK_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && e.request.url === SDK_URL) {
    e.respondWith(caches.open(SDK_CACHE).then(c => c.match(e.request.url).then(hit => hit ||
      fetch(e.request).then(res => { if (res.ok) c.put(e.request.url, res.clone()); return res; }))));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit ||
      fetch(e.request).catch(() => e.request.mode === 'navigate' ? c.match('./index.html') : Response.error())))
  );
});
