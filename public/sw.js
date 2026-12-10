// Offline support and fast opening: the app opens from the saved copy at once,
// and a fresh copy is fetched in the background for the next time you open it.
const CACHE = 'monk';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))) // remove old versions
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // the page itself is stored as './' (Cloudflare redirects /index.html to /)
  const key = req.mode === 'navigate' ? new URL('./', location).href : url.origin + url.pathname;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(key);
    const net = fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok && !res.redirected) cache.put(key, res.clone());
      return res;
    });
    if (saved) { e.waitUntil(net.catch(() => {})); return saved; } // instant
    return net; // first open: nothing saved yet
  })());
});

// Reminders: always show something (iOS can switch push off if a push shows nothing).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { /* show a generic one */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Monk', { body: d.body || 'Time to check in.', tag: d.tag, icon: 'icon-180.png' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) =>
    list.length ? list[0].focus() : self.clients.openWindow('./')));
});
