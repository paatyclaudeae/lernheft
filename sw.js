// Lernheft works without internet: all app files are stored on first visit.
const CACHE = 'lernheft-653b57972ff';
const FILES = ["./app.js", "./boot.js", "./fonts.css", "./inter-latin-ext.woff2", "./inter-latin.woff2", "./space-grotesk-latin-ext.woff2", "./space-grotesk-latin.woff2", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./index.html", "./manifest.webmanifest", "./jspdf.umd.min.js", "./pdf.min.js", "./pdf.worker.min.js"];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('lernheft-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(e.request.mode === 'navigate' ? './index.html' : e.request, { ignoreSearch: true });
    return hit || fetch(e.request);
  })());
});
