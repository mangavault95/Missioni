// Service worker: cache dell'app + notifiche push
const CACHE = 'missioni-v8';
const SHELL = ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/icons.js', '/js/mapstyle.js', '/js/geo.js', '/js/util.js', '/js/sfx.js', '/js/vault.js', '/js/docview.js',
  '/vendor/maplibre/maplibre-gl.js', '/vendor/maplibre/maplibre-gl.css', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// rete prima, cache come fallback (solo stessa origine, mai le API)
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('/')))
  );
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: 'Missioni', body: e.data && e.data.text() }; }
  const url = d.missionId ? '/?mission=' + d.missionId : '/';
  e.waitUntil(self.registration.showNotification(d.title || 'Missioni', {
    body: d.body || '', tag: d.tag, renotify: !!d.tag, silent: !!d.silent,
    icon: '/icons/icon-192.png', badge: '/icons/badge.png', data: { url }, vibrate: [80, 40, 80],
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { c.postMessage({ type: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
