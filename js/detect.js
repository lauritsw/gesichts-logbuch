// Version 3: Pickel und Pickelmale auf den Fotos finden (eigenes Startmodell YOLO26s,
// trainiert am 01.12.2026 auf öffentlichen Roboflow-Daten). Das Modell läuft in einem
// Web Worker mit ONNX Runtime Web; die App zeigt Funde nur als Vorschläge an.

export const DETECT_MODEL = {
  name: 'pickel-v1',
  size: 640,
  mb: 38,
  classes: ['pickel', 'pickelmal'],
  // Ab diesem Wert wird ein Fund als Vorschlag gezeigt. Beste Schwelle im Test war 0,10 –
  // dort fehlten aber viele Markierungen. Für Vorschläge höher, damit nicht zu viele falsche
  // kommen; Pickelmale (Test-AP50 0,15) deutlich strenger als Pickel (0,49).
  threshold: { pickel: 0.25, pickelmal: 0.4 },
};

const MODEL_URL = new URL('../models/pickel-v1.onnx', import.meta.url).href;
const CACHE = 'gl-model-v1';
const CACHE_KEY = new URL('../models/__cache/pickel-v1.onnx', import.meta.url).href;

export const detectInfo = { source: null, ms: [] };

// ---------- Worker ----------
let worker = null, seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./detect-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.ok) w.resolve(e.data); else w.reject(new Error(e.data.error));
  };
  worker.onerror = (e) => {
    const err = new Error(`Erkennung: ${e.message || 'Fehler im Hintergrund'}`);
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    worker = null;
    ready = null;
  };
  return worker;
}
function call(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

// ---------- Modell laden (einmalig, danach aus dem Speicher) ----------
export async function modelCached() {
  try { return !!(await (await caches.open(CACHE)).match(CACHE_KEY)); } catch { return false; }
}

async function modelBytes(onStatus) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch {}
  const hit = cache ? await cache.match(CACHE_KEY) : null;
  if (hit) { detectInfo.source = 'gespeichert'; return await hit.arrayBuffer(); }
  onStatus?.(`Erkennungsmodell wird einmalig geladen (ca. ${DETECT_MODEL.mb} MB) …`);
  let res;
  try { res = await fetch(MODEL_URL, { cache: 'no-cache' }); } catch { throw new Error('Erkennungsmodell nicht erreichbar – Internetverbindung prüfen'); }
  if (!res.ok || (res.headers.get('content-type') || '').includes('text/html')) throw new Error(`Erkennungsmodell nicht ladbar (${res.status})`);
  const ab = await res.arrayBuffer();
  if (cache) {
    try { await cache.put(CACHE_KEY, new Response(ab.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } })); } catch {}
  }
  detectInfo.source = 'GitHub Pages';
  return ab;
}

let ready = null;
// 3.6: Hintergrund-Rechner beenden (gibt das Modell frei); beim nächsten Mal wird er neu gestartet
export function releaseDetector() {
  if (!worker || waiting.size) return false;
  worker.terminate();
  worker = null;
  ready = null;
  return true;
}
export function loadDetector(onStatus) {
  if (!ready) {
    ready = (async () => {
      const ab = await modelBytes(onStatus);
      onStatus?.('Erkennung wird vorbereitet …');
      await call({ type: 'load', bytes: ab }, [ab]);
      return true;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

// ---------- Erkennen ----------
// Wie im Training-Notebook: Seitenverhältnis behalten, mittig auf 640 × 640 mit Grau (114)
// auffüllen, RGB/255. Ausgang [1, 300, 6]: x1, y1, x2, y2, Wert, Klasse (Eingangspixel).
// → [{ cls, score, box: [x1, y1, x2, y2] }] in Pixeln von `canvas`
export async function detectCanvas(canvas, { minScore = 0.05 } = {}) {
  await loadDetector();
  const G = DETECT_MODEL.size, W = canvas.width, H = canvas.height;
  const r = Math.min(G / W, G / H);
  const nw = Math.round(W * r), nh = Math.round(H * r);
  const px = Math.floor((G - nw) / 2), py = Math.floor((G - nh) / 2);
  const c = document.createElement('canvas');
  c.width = G; c.height = G;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(114,114,114)';
  g.fillRect(0, 0, G, G);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, px, py, nw, nh);
  const d = g.getImageData(0, 0, G, G).data;
  c.width = 0; c.height = 0;
  const N = G * G, x = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    x[i] = d[4 * i] / 255;
    x[N + i] = d[4 * i + 1] / 255;
    x[2 * N + i] = d[4 * i + 2] / 255;
  }
  const res = await call({ type: 'run', data: x, dims: [1, 3, G, G] }, [x.buffer]);
  detectInfo.ms.push(Math.round(res.ms));
  if (detectInfo.ms.length > 12) detectInfo.ms.shift();
  const a = res.data, n = res.dims[1], k = res.dims[2];
  const out = [];
  for (let i = 0; i < n; i++) {
    const score = a[i * k + 4];
    const cls = DETECT_MODEL.classes[Math.round(a[i * k + 5])];
    if (!cls || !(score >= minScore)) continue;
    const x1 = Math.max(0, Math.min(W, (a[i * k] - px) / r)), y1 = Math.max(0, Math.min(H, (a[i * k + 1] - py) / r));
    const x2 = Math.max(0, Math.min(W, (a[i * k + 2] - px) / r)), y2 = Math.max(0, Math.min(H, (a[i * k + 3] - py) / r));
    if (x2 - x1 < 1 || y2 - y1 < 1) continue;
    out.push({ cls, score, box: [x1, y1, x2, y2] });
  }
  return out;
}
