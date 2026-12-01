// Gesichtskarte: Jedes Foto wird über das MediaPipe-Gesichtsnetz (468 Punkte,
// 898 Dreiecke) auf eine flache Vorlage (UV-Koordinaten des Standardmodells)
// abgewickelt. Aus mehreren Winkeln nimmt die App für jede Stelle das Foto,
// auf dem sie am direktesten zur Kamera zeigt, und gleicht die Helligkeit an.

import { UV, TRI, TZONE, ZONE_KEYS } from './facemesh-data.js';
import { LIN, labLin, odPlane, median } from './color.js';

export const MAP_SIZE = 1024; // 2.1: schärfere Karte (vorher 640) für die höher aufgelösten Fotos
export const PIMPLE_TYPES = ['Mitesser offen', 'Mitesser geschlossen', 'Papel', 'Pustel', 'Knoten', 'Zyste', 'Weiß nicht'];
export const MAP_VERSION = 2;
export const GRID = 64;
const SAMPLE_STEP = Math.max(4, Math.round(MAP_SIZE / 160)); // etwa gleich viele Proben wie bei 640
export const ZONE_LABELS = {
  stirn: 'Stirn', nase: 'Nase', wange_r: 'Wange rechts', wange_l: 'Wange links', kinn: 'Kinn & Mund', kiefer: 'Kieferlinie',
};
const NT = TRI.length / 3;

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// ---------- Zonenmaske (je Pixel: Zonenindex, −1 = Auge/Braue/Lippe, −2 = außerhalb des Gesichts) ----------
// Dreiecke pixelgenau rastern (ohne Kantenglättung, damit keine Mischwerte an Nähten entstehen)
function rasterTriangle(x0, y0, x1, y1, x2, y2, M, fn) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(M - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(M - 1, Math.ceil(Math.max(y0, y1, y2)));
  const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(den) < 1e-9) return;
  const eps = -1e-6;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / den;
      const b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / den;
      if (a >= eps && b >= eps && 1 - a - b >= eps) fn(y * M + x);
    }
  }
}
function triUV(t, M) {
  const out = [];
  for (let k = 0; k < 3; k++) {
    const i = TRI[3 * t + k];
    out.push(UV[2 * i] * M, (1 - UV[2 * i + 1]) * M);
  }
  return out;
}

let maskCache = null;
export function zoneMask() {
  if (maskCache) return maskCache;
  const M = MAP_SIZE;
  const mask = new Int8Array(M * M).fill(-2);
  for (let t = 0; t < NT; t++) {
    const z = TZONE[t] >= 0 ? TZONE[t] : -1;
    const [a, b, c, d, e, f] = triUV(t, M);
    rasterTriangle(a, b, c, d, e, f, M, (p) => { mask[p] = z; });
  }
  maskCache = mask;
  return mask;
}

// Umriss je Zone als SVG-Pfad (für die Anzeige)
let outlineCache = null;
export function zoneOutlines() {
  if (outlineCache) return outlineCache;
  const out = {};
  for (const k of ZONE_KEYS) out[k] = '';
  for (let t = 0; t < NT; t++) {
    const z = TZONE[t];
    if (z < 0) continue;
    let d = '';
    for (let k = 0; k < 3; k++) {
      const i = TRI[3 * t + k];
      d += `${k ? 'L' : 'M'}${(UV[2 * i] * 100).toFixed(2)} ${((1 - UV[2 * i + 1]) * 100).toFixed(2)}`;
    }
    out[ZONE_KEYS[z]] += d + 'Z';
  }
  outlineCache = out;
  return out;
}

// Mittelpunkt je Zone in Kartenkoordinaten 0–1 (für Beschriftungen)
export function zoneCenters() {
  const mask = zoneMask(), M = MAP_SIZE;
  const acc = ZONE_KEYS.map(() => [0, 0, 0]);
  for (let p = 0; p < M * M; p += 3) {
    const z = mask[p];
    if (z < 0) continue;
    acc[z][0] += p % M; acc[z][1] += Math.floor(p / M); acc[z][2]++;
  }
  const out = {};
  ZONE_KEYS.forEach((k, z) => { out[k] = acc[z][2] ? [acc[z][0] / acc[z][2] / M, acc[z][1] / acc[z][2] / M] : [0.5, 0.5]; });
  return out;
}

// ---------- Fotos ----------
export async function loadPhotoCanvas(blob, maxSide = 2048) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = canvas(Math.round(img.naturalWidth * s), Math.round(img.naturalHeight * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Gesichtspunkte eines Fotos (normiert, 468 × [x, y, z]) oder null
export async function detectLandmarks(photoCanvas, landmarker) {
  let lm = landmarker.detect(photoCanvas)?.faceLandmarks?.[0];
  if (!lm) {
    // zweiter Versuch in anderer Größe – die Gesichtssuche findet nicht jedes Gesicht in jeder Größe
    const s = 832 / Math.max(photoCanvas.width, photoCanvas.height);
    if (s < 0.9) {
      const c = canvas(Math.round(photoCanvas.width * s), Math.round(photoCanvas.height * s));
      c.getContext('2d').drawImage(photoCanvas, 0, 0, c.width, c.height);
      lm = landmarker.detect(c)?.faceLandmarks?.[0];
      c.width = c.height = 0;
    }
  }
  if (!lm || lm.length < 468) return null;
  const out = new Array(468 * 3);
  for (let i = 0; i < 468; i++) {
    out[3 * i] = Math.round(lm[i].x * 1e5) / 1e5;
    out[3 * i + 1] = Math.round(lm[i].y * 1e5) / 1e5;
    out[3 * i + 2] = Math.round(lm[i].z * 1e5) / 1e5;
  }
  return out;
}

// Wie direkt zeigt jedes Dreieck zur Kamera (0–1)
export function facingPerTriangle(lm, W, H) {
  const f = new Float32Array(NT);
  for (let t = 0; t < NT; t++) {
    const a = TRI[3 * t], b = TRI[3 * t + 1], c = TRI[3 * t + 2];
    const ax = lm[3 * a] * W, ay = lm[3 * a + 1] * H, az = lm[3 * a + 2] * W;
    const ux = lm[3 * b] * W - ax, uy = lm[3 * b + 1] * H - ay, uz = lm[3 * b + 2] * W - az;
    const vx = lm[3 * c] * W - ax, vy = lm[3 * c + 1] * H - ay, vz = lm[3 * c + 2] * W - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    f[t] = nz / nl;
  }
  // Die meisten Dreiecke zeigen zur Kamera: deren Vorzeichen ist „vorne“
  const sign = median(Array.from(f)) >= 0 ? 1 : -1;
  for (let t = 0; t < NT; t++) f[t] = Math.max(0, f[t] * sign);
  return f;
}

function affine(s, d) {
  const [x0, y0, x1, y1, x2, y2] = s, [u0, v0, u1, v1, u2, v2] = d;
  const den = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1);
  if (Math.abs(den) < 1e-9) return null;
  return [
    (u0 * (y1 - y2) + u1 * (y2 - y0) + u2 * (y0 - y1)) / den,
    (v0 * (y1 - y2) + v1 * (y2 - y0) + v2 * (y0 - y1)) / den,
    (u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0)) / den,
    (v0 * (x2 - x1) + v1 * (x0 - x2) + v2 * (x1 - x0)) / den,
    (u0 * (x1 * y2 - x2 * y1) + u1 * (x2 * y0 - x0 * y2) + u2 * (x0 * y1 - x1 * y0)) / den,
    (v0 * (x1 * y2 - x2 * y1) + v1 * (x2 * y0 - x0 * y2) + v2 * (x0 * y1 - x1 * y0)) / den,
  ];
}

// Ein Foto auf die Vorlage abwickeln → { rgba, face }
function unwrap(src, lm, facing) {
  const M = MAP_SIZE, W = src.width, H = src.height;
  const c = canvas(M, M), ctx = c.getContext('2d', { willReadFrequently: true });
  const fbuf = new Uint8Array(M * M);
  for (let t = 0; t < NT; t++) {
    if (facing[t] < 0.12) continue;
    const s = [], d = [];
    for (let k = 0; k < 3; k++) {
      const i = TRI[3 * t + k];
      s.push(lm[3 * i] * W, lm[3 * i + 1] * H);
      d.push(UV[2 * i] * M, (1 - UV[2 * i + 1]) * M);
    }
    const m = affine(s, d);
    if (!m) continue;
    // Ziel-Dreieck leicht vergrößert beschneiden, damit keine Nähte entstehen
    const cx = (d[0] + d[2] + d[4]) / 3, cy = (d[1] + d[3] + d[5]) / 3;
    ctx.save();
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      const x = d[2 * k], y = d[2 * k + 1], l = Math.hypot(x - cx, y - cy) || 1;
      const ex = x + (x - cx) / l * 0.8, ey = y + (y - cy) / l * 0.8;
      k ? ctx.lineTo(ex, ey) : ctx.moveTo(ex, ey);
    }
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.drawImage(src, 0, 0);
    ctx.restore();
    const v = Math.round(facing[t] * 255);
    rasterTriangle(d[0], d[1], d[2], d[3], d[4], d[5], M, (p) => { fbuf[p] = v; });
  }
  const rgba = ctx.getImageData(0, 0, M, M).data;
  const face = new Uint8Array(M * M);
  for (let p = 0; p < M * M; p++) face[p] = rgba[4 * p + 3] > 200 ? fbuf[p] : 0;
  return { rgba, face };
}

// Karte aus den Fotos eines Zeitpunkts bauen.
// photos: [{ id, angle, canvas, lm }] → { imageData, gains, coverage }
export function composeMap(photos, { normalize = true } = {}) {
  const M = MAP_SIZE, N = M * M;
  const layers = [];
  for (const p of photos) {
    const f = facingPerTriangle(p.lm, p.canvas.width, p.canvas.height);
    layers.push({ ...unwrap(p.canvas, p.lm, f), angle: p.angle, id: p.id });
  }
  if (!layers.length) return null;
  const ref = layers.find((l) => l.angle === 'vorne') || layers[0];
  // Helligkeit/Farbe der anderen Winkel an das Frontfoto angleichen
  for (const l of layers) {
    l.gain = [1, 1, 1];
    if (l === ref) continue;
    const sr = [0, 0, 0], sl = [0, 0, 0];
    let n = 0;
    for (let p = 0; p < N; p += 2) {
      if (ref.face[p] > 140 && l.face[p] > 90) {
        for (let c = 0; c < 3; c++) { sr[c] += ref.rgba[4 * p + c]; sl[c] += l.rgba[4 * p + c]; }
        n++;
      }
    }
    if (n > 500) l.gain = sr.map((v, c) => Math.min(1.4, Math.max(0.7, v / Math.max(1, sl[c]))));
  }
  const out = new ImageData(M, M);
  const o = out.data;
  const mask = zoneMask();
  let covered = 0;
  for (let p = 0; p < N; p++) {
    if (mask[p] === -2) { o[4 * p] = o[4 * p + 1] = o[4 * p + 2] = o[4 * p + 3] = 255; continue; }
    let ws = 0, r = 0, g = 0, b = 0;
    for (const l of layers) {
      const fv = l.face[p];
      if (fv < 30) continue;
      const w = (fv / 255) ** 4;
      ws += w;
      r += w * l.rgba[4 * p] * l.gain[0];
      g += w * l.rgba[4 * p + 1] * l.gain[1];
      b += w * l.rgba[4 * p + 2] * l.gain[2];
    }
    if (ws > 0) {
      o[4 * p] = Math.min(255, r / ws); o[4 * p + 1] = Math.min(255, g / ws); o[4 * p + 2] = Math.min(255, b / ws);
      covered++;
    } else {
      o[4 * p] = o[4 * p + 1] = o[4 * p + 2] = 0;
    }
    o[4 * p + 3] = 255;
  }
  const exposure = normalize ? normalizeExposure(out, mask) : 1;
  return {
    imageData: out, exposure: Math.round(exposure * 1000) / 1000,
    gains: Object.fromEntries(layers.map((l) => [l.angle, l.gain.map((x) => Math.round(x * 1000) / 1000)])), coverage: covered / N,
  };
}

// Belichtung angleichen: Die mittlere Helligkeit von Stirn und Wangen wird auf einen
// festen Wert gebracht. Das gleicht hellere und dunklere Fotos aus (der Rot-Wert a*
// hängt auch von der Helligkeit ab). Der Farbton bleibt unverändert: Alle drei
// Farbkanäle werden im linearen Farbraum mit demselben Faktor skaliert.
// Grenze: Wärmeres oder kälteres Licht lässt sich so nicht korrigieren.
const TARGET_Y = 0.35; // entspricht etwa L* 66
function toSRGB(c) {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}
function normalizeExposure(out, mask) {
  const o = out.data, N = MAP_SIZE * MAP_SIZE, ys = [];
  const calm = new Set([ZONE_KEYS.indexOf('stirn'), ZONE_KEYS.indexOf('wange_r'), ZONE_KEYS.indexOf('wange_l')]);
  for (let p = 0; p < N; p += 3) {
    if (!calm.has(mask[p])) continue;
    const r = o[4 * p], g = o[4 * p + 1], b = o[4 * p + 2];
    if (r + g + b < 45 || Math.max(r, g, b) >= 250) continue;
    ys.push(0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b]);
  }
  if (ys.length < 500) return 1;
  const k = Math.min(2, Math.max(0.5, TARGET_Y / median(ys)));
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = toSRGB(LIN[v] * k);
  for (let p = 0; p < N; p++) {
    if (mask[p] === -2) continue;
    o[4 * p] = lut[o[4 * p]]; o[4 * p + 1] = lut[o[4 * p + 1]]; o[4 * p + 2] = lut[o[4 * p + 2]];
  }
  return k;
}

// ---------- Messen ----------
// Gültiges Hautpixel: in einer Hautzone, abgedeckt (nicht schwarz), nicht überbelichtet
function valid(d, p, mask) {
  if (mask[p] < 0) return false;
  const r = d[4 * p], g = d[4 * p + 1], b = d[4 * p + 2];
  return r + g + b > 45 && Math.max(r, g, b) < 250;
}

// Zonenwerte, Raster und ggf. Proben für die Farbtrennung
export function measureMap(imageData, { wantSamples = false } = {}) {
  const M = MAP_SIZE, d = imageData.data, mask = zoneMask();
  const za = ZONE_KEYS.map(() => []), zl = ZONE_KEYS.map(() => []);
  const zp = ZONE_KEYS.map(() => [0, 0, 0]);
  const G = GRID, cell = M / G;
  const ga = new Float32Array(G * G), gl = new Float32Array(G * G), gp1 = new Float32Array(G * G), gp2 = new Float32Array(G * G), gn = new Uint16Array(G * G);
  const samples = [];
  for (let y = 0; y < M; y++) {
    for (let x = 0; x < M; x++) {
      const p = y * M + x;
      if (!valid(d, p, mask)) continue;
      const r = LIN[d[4 * p]], g = LIN[d[4 * p + 1]], b = LIN[d[4 * p + 2]];
      const [L, a] = labLin(r, g, b);
      const [p1, p2] = odPlane(r, g, b);
      const z = mask[p];
      if ((x + y) % 2 === 0) { za[z].push(a); zl[z].push(L); }
      zp[z][0] += p1; zp[z][1] += p2; zp[z][2]++;
      const gi = Math.floor(y / cell) * G + Math.floor(x / cell);
      ga[gi] += a; gl[gi] += L; gp1[gi] += p1; gp2[gi] += p2; gn[gi]++;
      if (wantSamples && (x % SAMPLE_STEP === 0) && (y % SAMPLE_STEP === 0)) samples.push(p1, p2);
    }
  }
  const minN = cell * cell * 0.3;
  for (let i = 0; i < G * G; i++) {
    if (gn[i] < minN) { ga[i] = gl[i] = gp1[i] = gp2[i] = NaN; continue; }
    ga[i] /= gn[i]; gl[i] /= gn[i]; gp1[i] /= gn[i]; gp2[i] /= gn[i];
  }
  const zones = {};
  ZONE_KEYS.forEach((k, z) => {
    if (za[z].length < 200) return;
    zones[k] = {
      n: zp[z][2],
      a: Math.round(median(za[z]) * 100) / 100,
      L: Math.round(median(zl[z]) * 100) / 100,
      p1: zp[z][0] / zp[z][2],
      p2: zp[z][1] / zp[z][2],
    };
  });
  return { zones, grid: { a: ga, L: gl, p1: gp1, p2: gp2 }, samples: wantSamples ? new Float32Array(samples) : null };
}

// Fleck-Messung um eine Stelle (u, v in 0–1): Kreis gegen Ring
export function measureSpot(imageData, u, v, rFrac = 0.012) {
  const M = MAP_SIZE, d = imageData.data, mask = zoneMask();
  const cx = u * M, cy = v * M, r = rFrac * M, R = r * 2.4;
  const inA = [], inL = [], ringA = [], ringL = [];
  for (let y = Math.floor(cy - R); y <= Math.ceil(cy + R); y++) {
    if (y < 0 || y >= M) continue;
    for (let x = Math.floor(cx - R); x <= Math.ceil(cx + R); x++) {
      if (x < 0 || x >= M) continue;
      const p = y * M + x;
      if (!valid(d, p, mask)) continue;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > R) continue;
      const [L, a] = labLin(LIN[d[4 * p]], LIN[d[4 * p + 1]], LIN[d[4 * p + 2]]);
      if (dist <= r) { inA.push(a); inL.push(L); } else if (dist > r * 1.3) { ringA.push(a); ringL.push(L); }
    }
  }
  if (inA.length < 8 || ringA.length < 20) return null;
  return {
    da: Math.round((median(inA) - median(ringA)) * 100) / 100,
    dL: Math.round((median(inL) - median(ringL)) * 100) / 100,
  };
}

export async function blobToImageData(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = canvas(MAP_SIZE, MAP_SIZE), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, MAP_SIZE, MAP_SIZE);
    return ctx.getImageData(0, 0, MAP_SIZE, MAP_SIZE);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function imageDataToBlob(imageData, q = 0.92) {
  const c = canvas(imageData.width, imageData.height);
  c.getContext('2d').putImageData(imageData, 0, 0);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', q));
}
