/* Offline-Cache für die App-Hülle. Chess.com-Daten werden immer frisch geladen. */
const V = 'schachlernen-v6';
const SHELL = ['./', './index.html', './app.css', './app.js', './config.js', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname === 'api.chess.com' || u.hostname.endsWith('.supabase.co')) return;
  const ok = u.origin === location.origin || ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(u.hostname);
  if (!ok) return;
  // Eigene Dateien: zuerst Netz (Updates sofort), offline aus dem Cache. Bibliotheken: Cache zuerst.
  e.respondWith(caches.open(V).then(async c => {
    if (u.origin === location.origin) {
      try { const r = await fetch(e.request, { cache:'no-cache' }); if (r.ok) c.put(e.request, r.clone()); return r; }
      catch { return (await c.match(e.request)) || (await c.match('./index.html')); }
    }
    const hit = await c.match(e.request);
    if (hit) return hit;
    const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r;
  }));
});
