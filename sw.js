// Service Worker: speichert die App für den Offline-Betrieb.
// Bei jedem Update VERSION erhöhen (gleich wie in js/version.js).
// Fotos und Einträge liegen in IndexedDB und werden hier nie angefasst.

const VERSION = '3.13.0';
const CACHE = `gl-app-${VERSION}`;
const ORT_CACHE = 'gl-ort-1.31.1';
const OCR_CACHE = 'gl-ocr-7.0.0';
const DATA_CACHE = 'gl-data';
// 3.9.1: MediaPipe (Gesichtserkennung, ca. 10 MB) in eigenem Speicher, der bei App-Updates bleibt –
// vorher wurde es bei jedem Update neu geladen. Bei einer neuen MediaPipe-Version die Nummer erhöhen.
const MP_CACHE = 'gl-mp-1';
const MP_ASSETS = [
  './vendor/mediapipe/vision_bundle.js',
  './vendor/mediapipe/wasm/vision_wasm_internal.js',
  './vendor/mediapipe/wasm/vision_wasm_internal.wasm',
];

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
  './js/meshx.js',
  './js/facemesh-data.js',
  './js/color.js',
  './js/analysis.js',
  './js/knowledge.js',
  './js/healing.js',
  './js/detect.js',
  './js/detect-worker.js',
  './js/suggest.js',
  './js/diag.js',
  './js/align.js',
  './js/ocr.js',
  './js/textscan.js',
  './js/prodsearch.js',
  './js/shared.js',
  './js/influence.js',
  './vendor/zbar/zbar.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))),
    // MediaPipe nur laden, wenn es noch nicht gespeichert ist (offline nutzbar, aber nicht bei jedem Update neu)
    (async () => {
      const mp = await caches.open(MP_CACHE);
      for (const u of MP_ASSETS) if (!(await mp.match(u, { ignoreSearch: true }))) await mp.add(new Request(u, { cache: 'reload' }));
    })(),
  ]));
  // Kein skipWaiting hier: Die App übernimmt das Update selbst (3.8: sofort, mit „Update wird
  // geladen …“) und lädt dann neu – so laufen nie alte Seite und neue Dateien gemischt.
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      // Nur alte App-Versionen löschen. Modell-Cache (gl-model-…) und Erkennung (gl-ort-…) bleiben,
      // außer eine ältere ONNX-Runtime-Version.
      if ((key.startsWith('gl-app-') && key !== CACHE) || (key.startsWith('gl-ort-') && key !== ORT_CACHE) || (key.startsWith('gl-ocr-') && key !== OCR_CACHE) || (key.startsWith('gl-mp-') && key !== MP_CACHE)) await caches.delete(key);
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

  // Produktliste (3.2): wird wöchentlich neu gebaut → zuerst aus dem Netz, ohne Netz die gespeicherte.
  // Gemeinsame Liste (3.6) genauso: neue Einträge sind sofort da, ohne App-Update.
  if (url.pathname.endsWith('/data/obf-index.json') || url.pathname.endsWith('/data/produkte.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(DATA_CACHE);
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) { cache.put(req, res.clone()).catch(() => {}); return res; }
        const hit = await cache.match(req, { ignoreSearch: true });
        return hit || res;
      } catch (e) {
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        throw e;
      }
    })());
    return;
  }

  // Erkennung (Version 3): ONNX Runtime Web erst bei Bedarf laden und dann behalten –
  // eigener Speicher, der bei App-Updates nicht gelöscht wird
  // Texterkennung (3.1) genauso: Tesseract.js erst bei Bedarf, dann behalten
  const lazy = url.pathname.includes('/vendor/ort/') ? ORT_CACHE : url.pathname.includes('/vendor/tesseract/') ? OCR_CACHE
    : url.pathname.includes('/vendor/mediapipe/') ? MP_CACHE : null;
  if (lazy) {
    event.respondWith((async () => {
      const cache = await caches.open(lazy);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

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
