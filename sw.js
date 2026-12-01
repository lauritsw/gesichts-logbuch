// Service Worker: speichert die App für den Offline-Betrieb.
// Bei jedem Update VERSION erhöhen (gleich wie in js/version.js).
// Fotos und Einträge liegen in IndexedDB und werden hier nie angefasst.

const VERSION = '2.2.0';
const CACHE = `gl-app-${VERSION}`;

const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/db.js',
  './js/util.js',
  './js/settings.js',
  './js/version.js',
  './js/inci.js',
  './js/capture.js',
  './js/photoproc.js',
  './js/camtest.js',
  './js/types.js',
  './js/mapedit.js',
  './js/barcode.js',
  './js/backup.js',
  './js/facemap.js',
  './js/facemesh-data.js',
  './js/color.js',
  './js/analysis.js',
  './js/knowledge.js',
  './vendor/mediapipe/vision_bundle.js',
  './vendor/mediapipe/wasm/vision_wasm_internal.js',
  './vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  './vendor/zbar/zbar.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
  );
  // Kein skipWaiting hier: Die App zeigt „Update bereit“ und startet erst auf Tipp neu.
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      // Nur alte App-Versionen löschen. Der Modell-Cache (gl-model-…) bleibt.
      if (key.startsWith('gl-app-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Nutzungsstatistik von MediaPipe nie nach außen lassen
  if (url.hostname === 'odml.pa.googleapis.com') {
    event.respondWith(new Response(null, { status: 204 }));
    return;
  }

  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    return fetch(req);
  })());
});
