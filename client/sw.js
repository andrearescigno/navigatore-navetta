// Tiene una copia dell'app sul telefono. vite.config.ts riempie versione ed elenco dei file.
const CACHE = 'navetta-' + '__VERSION__';
const FILES = ['__FILES__'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(async (c) => {
    await Promise.all(FILES.map(async (u) => { const r = await fetch(u, { cache: 'reload' }); if (!r.ok || r.redirected) throw new Error(u); await c.put(u, r); }));
    await self.skipWaiting();
  }));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('navetta-') && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    // prima la rete, per avere gli aggiornamenti; se non risponde subito, la copia salvata
    if (u.pathname !== '/') return;
    e.respondWith((async () => {
      const saved = await caches.match('/', { cacheName: CACHE }), net = fetch(e.request);
      if (!saved) return net;
      return Promise.race([net.catch(() => saved), new Promise((r) => setTimeout(() => r(saved), 2500))]);
    })());
  } else e.respondWith(caches.match(u.pathname, { cacheName: CACHE }).then((r) => r ?? fetch(e.request)));
});
