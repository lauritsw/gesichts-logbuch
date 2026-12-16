// Gesichtskarte: Jedes Foto wird über das MediaPipe-Gesichtsnetz (468 Punkte,
// 898 Dreiecke) auf eine flache Vorlage (UV-Koordinaten des Standardmodells)
// abgewickelt. Jede Fläche kommt aus genau einem Foto (vorzugsweise dem Frontfoto,
// Seitenfotos nur dort, wo das Frontfoto die Stelle sehr schräg zeigt) – so entstehen
// weder Doppelbilder noch ein Flickenteppich. An den wenigen Übergängen wird in zwei
// Ebenen überblendet (wie beim Panorama-Zusammensetzen): Helligkeit/Farbe breit,
// feine Einzelheiten schmal.

import { UV, TRI, TZONE, ZONE_KEYS } from './facemesh-data.js';
import { UVX, TRIX, TZX, NTX, NT0, EXT_ZONE, extendLm } from './meshx.js';
import { LIN, labLin, odPlane, median } from './color.js';
import { captureIdle, makeYielder } from './util.js';

export const MAP_SIZE = 2048; // 3.3: doppelt so fein (vorher 1024), Fotos in voller Größe
export const PIMPLE_TYPES = ['Mitesser offen', 'Mitesser geschlossen', 'Papel', 'Pustel', 'Knoten', 'Zyste', 'Weiß nicht'];
export const MAP_VERSION = 6; // 3.9.6: obere Stirn, Foto je Stelle nach Schärfe, bikubisch (3.5.0: an der Bezugskarte ausgerichtet)
export const GRID = 64;
const MEAS_STEP = 2; // Zonen/Raster: jedes 2. Pixel messen – gleich viele Werte wie früher bei 1024
const SAMPLE_STEP = MEAS_STEP * Math.max(2, Math.round(MAP_SIZE / 320)); // etwa gleich viele Proben wie früher
export const PHOTO_MAX = 4096; // Fotos für die Karte nicht verkleinern (12-MP-Ausschnitte sind kleiner)
const MIN_FACING = 0.12; // flacher zur Kamera geneigte Stellen eines Fotos werden nicht genutzt
const LOWF = 4;          // grobe Ebene in ¼ Auflösung (512 × 512)
const R_LOW = 5;         // Weichzeichner der groben Ebene (≈ 22 Kartenpixel)
const TAU = 0.02;        // wie hart zwischen Fotos gewechselt wird
const FRONT_BIAS = 0.12; // 3.4.1: Frontfoto bevorzugen – Seitenfotos nur, wo sie klar besser sind
const R_SEL = 10;        // Glättung der Auswahl (≈ 40 Kartenpixel) → große zusammenhängende Flächen
const R_GAIN = 16;       // örtlicher Helligkeitsausgleich der Seitenfotos (≈ 65 Kartenpixel)
const DETAIL_W = 0.6;    // 3.9.6: Gewicht der Schärfe bei der Fotowahl (doppelt so viele Einzelheiten ≈ +0,42)
export const ZONE_LABELS = {
  stirn: 'Stirn', nase: 'Nase', wange_r: 'Wange rechts', wange_l: 'Wange links', kinn: 'Kinn & Mund', kiefer: 'Kieferlinie',
};
const NT = NTX; // 3.9.6: mit oberer Stirn (meshx.js)

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function release(c) { if (c) { c.width = 0; c.height = 0; } } // gibt den Speicher in Safari sofort frei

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
    const i = TRIX[3 * t + k];
    out.push(UVX[2 * i] * M, (1 - UVX[2 * i + 1]) * M);
  }
  return out;
}

let maskCache = null;
export function zoneMask() {
  if (maskCache) return maskCache;
  const M = MAP_SIZE;
  const mask = new Int8Array(M * M).fill(-2);
  // obere Stirn zuerst, damit die Kante zum übrigen Netz gehört
  for (let t = NT0; t < NT; t++) {
    const [a, b, c, d, e, f] = triUV(t, M);
    rasterTriangle(a, b, c, d, e, f, M, (p) => { mask[p] = EXT_ZONE; });
  }
  for (let t = 0; t < NT0; t++) {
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
  for (let t = 0; t < NT0; t++) {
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
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Gesichtspunkte eines Fotos (normiert, 468 × [x, y, z]) oder null
// Gesichtspunkte auf einem gespeicherten (zugeschnittenen) Foto. Mehrere Versuche, weil die
// Gesichtssuche nicht jedes Gesicht in jeder Größe findet – zuletzt mit grauem Rand, falls das
// Gesicht das Bild fast ganz ausfüllt (3.4.3).
export async function detectLandmarks(photoCanvas, landmarker) {
  const W = photoCanvas.width, H = photoCanvas.height;
  const tries = [{ side: 0 }, { side: 1280 }, { side: 832 }, { side: 1024, pad: 0.3 }];
  for (const t of tries) {
    let src = photoCanvas, c = null, px = 0, py = 0, k = 1;
    if (t.side) {
      const pw = W * (1 + 2 * (t.pad || 0)), ph = H * (1 + 2 * (t.pad || 0));
      k = Math.min(1, t.side / Math.max(pw, ph));
      if (!t.pad && k > 0.9) continue;
      c = canvas(Math.round(pw * k), Math.round(ph * k));
      const g = c.getContext('2d');
      if (t.pad) { g.fillStyle = '#808080'; g.fillRect(0, 0, c.width, c.height); px = W * t.pad; py = H * t.pad; }
      g.drawImage(photoCanvas, px * k, py * k, W * k, H * k);
      src = c;
    }
    let lm = null;
    try { lm = landmarker.detect(src)?.faceLandmarks?.[0] || null; } catch (e) { console.warn('Gesichtspunkte', e); }
    if (c) { c.width = c.height = 0; }
    if (!lm || lm.length < 468) continue;
    const CW = t.side ? (W + 2 * px) : W, CH = t.side ? (H + 2 * py) : H;
    const out = new Array(468 * 3);
    for (let i = 0; i < 468; i++) {
      out[3 * i] = Math.round(((lm[i].x * CW - px) / W) * 1e5) / 1e5;
      out[3 * i + 1] = Math.round(((lm[i].y * CH - py) / H) * 1e5) / 1e5;
      out[3 * i + 2] = Math.round((lm[i].z * CW / W) * 1e5) / 1e5;
    }
    return out;
  }
  return null;
}

// Wie direkt zeigt jedes Dreieck zur Kamera (0–1)
export function facingPerTriangle(lm0, W, H) {
  const lm = extendLm(lm0);
  const f = new Float32Array(NT);
  for (let t = 0; t < NT; t++) {
    const a = TRIX[3 * t], b = TRIX[3 * t + 1], c = TRIX[3 * t + 2];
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

// Catmull-Rom-Gewichte für den Abstand t (0–1) zum linken inneren Nachbarn
function crw(t, w) {
  const t2 = t * t, t3 = t2 * t;
  w[0] = 0.5 * (-t3 + 2 * t2 - t);
  w[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  w[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  w[3] = 0.5 * (t3 - t2);
}

// Ein Foto auf die Vorlage abwickeln → { rgba, cov (1 = Stelle von diesem Foto abgedeckt), Blocksummen }
// 3.9.6: Jeder Kartenpunkt wird einzeln aus dem Foto geholt, bikubisch (Catmull-Rom) statt bilinear über
// drawImage. Bilinear mittelt zwischen zwei Fotopunkten und macht feine Einzelheiten weicher – die Karte
// vergrößert das Foto meist (das Gesicht ist auf dem Foto schmaler als 2048 Punkte).
// Ist das Foto feiner als die Karte, wird es vorher sauber verkleinert (sonst Treppen/Flimmern).
async function unwrap(src0, lm0, facing, Y) {
  const M = MAP_SIZE, lm = extendLm(lm0);
  let src = src0, tmp = null;
  {
    // Fotopunkte je Kartenpunkt (Gesichtsbreite 234 → 454)
    const dPh = Math.hypot((lm[3 * 454] - lm[3 * 234]) * src0.width, (lm[3 * 454 + 1] - lm[3 * 234 + 1]) * src0.height);
    const dUV = Math.hypot(UV[2 * 454] - UV[2 * 234], UV[2 * 454 + 1] - UV[2 * 234 + 1]) * M;
    const dens = dPh / Math.max(1, dUV);
    if (dens > 1.3) {
      const k = 1.15 / dens;
      tmp = canvas(Math.max(1, Math.round(src0.width * k)), Math.max(1, Math.round(src0.height * k)));
      const g = tmp.getContext('2d');
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src0, 0, 0, tmp.width, tmp.height);
      src = tmp;
    }
  }
  const W = src.width, H = src.height;
  const px = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  release(tmp);
  if (Y.due()) await Y.pause();
  const rgba = new Uint8ClampedArray(M * M * 4);
  const cov = new Uint8Array(M * M);
  const wx = new Float64Array(4), wy = new Float64Array(4);
  const W4 = W * 4;
  for (let t = 0; t < NT; t++) {
    if ((t & 7) === 0 && Y.due()) await Y.pause();
    if (facing[t] < MIN_FACING) continue;
    const s = [], d = [];
    for (let k = 0; k < 3; k++) {
      const i = TRIX[3 * t + k];
      s.push(lm[3 * i] * W, lm[3 * i + 1] * H);
      d.push(UVX[2 * i] * M, (1 - UVX[2 * i + 1]) * M);
    }
    const m = affine(d, s); // Karte → Foto
    if (!m) continue;
    const [x0, y0, x1, y1, x2, y2] = d;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(M - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(M - 1, Math.ceil(Math.max(y0, y1, y2)));
    const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(den) < 1e-9) continue;
    const eps = -1e-6;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const pxc = x + 0.5;
        const a = ((y1 - y2) * (pxc - x2) + (x2 - x1) * (py - y2)) / den;
        const b = ((y2 - y0) * (pxc - x2) + (x0 - x2) * (py - y2)) / den;
        if (a < eps || b < eps || 1 - a - b < eps) continue;
        // Stelle auf dem Foto (Pixelmitten bei .5)
        const sx = m[0] * pxc + m[2] * py + m[4] - 0.5, sy = m[1] * pxc + m[3] * py + m[5] - 0.5;
        if (sx < -0.5 || sy < -0.5 || sx > W - 0.5 || sy > H - 0.5) continue; // außerhalb des Fotos
        const ix = Math.floor(sx), iy = Math.floor(sy);
        crw(sx - ix, wx); crw(sy - iy, wy);
        let r = 0, g = 0, bl = 0;
        for (let j = 0; j < 4; j++) {
          const yy = Math.min(H - 1, Math.max(0, iy - 1 + j)), o = yy * W4, wyj = wy[j];
          for (let i = 0; i < 4; i++) {
            const xx = Math.min(W - 1, Math.max(0, ix - 1 + i)), q = o + 4 * xx, w = wx[i] * wyj;
            r += w * px[q]; g += w * px[q + 1]; bl += w * px[q + 2];
          }
        }
        const p = y * M + x, o4 = p << 2;
        rgba[o4] = r; rgba[o4 + 1] = g; rgba[o4 + 2] = bl; rgba[o4 + 3] = 255; // Uint8Clamped rundet und begrenzt
        cov[p] = 1;
      }
    }
  }
  // Blocksummen (4×4) für die grobe Ebene
  const L = M / LOWF, LL = L * L;
  const sr = new Float32Array(LL), sg = new Float32Array(LL), sb = new Float32Array(LL), cnt = new Float32Array(LL);
  for (let y = 0; y < M; y++) {
    if ((y & 63) === 0 && Y.due()) await Y.pause();
    const qy = (y >> 2) * L;
    for (let x = 0, p = y * M; x < M; x++, p++) {
      if (!cov[p]) continue;
      const i = p << 2, q = qy + (x >> 2);
      sr[q] += rgba[i]; sg[q] += rgba[i + 1]; sb[q] += rgba[i + 2]; cnt[q]++;
    }
  }
  return { rgba, cov, sr, sg, sb, cnt };
}

// 3.9.6: Wie viele feine Einzelheiten zeigt dieses Foto an jeder Stelle der Karte? (je 16 × 16 Kartenpunkte)
// Gemessen wird der Feinanteil der Helligkeit (Laplace auf 2 × 2 gemittelten Punkten, gegen Rauschen),
// im Verhältnis zur Helligkeit (dunklere Fotos sind nicht „unschärfer“) und gekappt, damit Glanzstellen,
// Haare und Brauen nicht überwiegen. Ein unscharfes oder an der Stelle schräg gesehenes Foto
// (dort auf der Karte gestreckt) liefert weniger.
export const DET_B = 16;
async function detailField(rgba, cov, Y) {
  const M = MAP_SIZE, H2 = M / 2, G = M / DET_B;
  const Yh = new Float32Array(H2 * H2), V = new Uint8Array(H2 * H2);
  for (let y = 0; y < H2; y++) {
    if ((y & 63) === 0 && Y.due()) await Y.pause();
    for (let x = 0; x < H2; x++) {
      const p = 2 * y * M + 2 * x;
      if (!cov[p] || !cov[p + 1] || !cov[p + M] || !cov[p + M + 1]) continue;
      const i0 = p << 2, i1 = i0 + 4, i2 = (p + M) << 2, i3 = i2 + 4;
      Yh[y * H2 + x] = (0.299 * (rgba[i0] + rgba[i1] + rgba[i2] + rgba[i3]) + 0.587 * (rgba[i0 + 1] + rgba[i1 + 1] + rgba[i2 + 1] + rgba[i3 + 1])
        + 0.114 * (rgba[i0 + 2] + rgba[i1 + 2] + rgba[i2 + 2] + rgba[i3 + 2])) / 4;
      V[y * H2 + x] = 1;
    }
  }
  const E = new Float32Array(G * G), N = new Float32Array(G * G);
  const per = DET_B / 2;
  for (let y = 1; y < H2 - 1; y++) {
    if ((y & 63) === 0 && Y.due()) await Y.pause();
    for (let x = 1; x < H2 - 1; x++) {
      const q = y * H2 + x;
      if (!V[q] || !V[q - 1] || !V[q + 1] || !V[q - H2] || !V[q + H2]) continue;
      const c = Yh[q];
      if (c < 20 || c > 245) continue; // zu dunkel oder ausgefressen
      const lap = Math.abs(4 * c - Yh[q - 1] - Yh[q + 1] - Yh[q - H2] - Yh[q + H2]) / c;
      const g = Math.floor(y / per) * G + Math.floor(x / per);
      E[g] += Math.min(lap, 0.08); N[g]++;
    }
  }
  const minN = per * per * 0.5;
  for (let g = 0; g < G * G; g++) E[g] = N[g] >= minN ? E[g] / N[g] : NaN;
  return E;
}

// Weichzeichner (Kastenfilter, mehrfach ≈ Gauß) auf einem L×L-Feld, arbeitet im Feld selbst
function boxBlur(a, L, r, passes) {
  const b = new Float32Array(a.length), w = 2 * r + 1;
  for (let it = 0; it < passes; it++) {
    for (let y = 0; y < L; y++) {
      const o = y * L;
      let s = 0;
      for (let x = -r; x <= r; x++) s += a[o + Math.min(L - 1, Math.max(0, x))];
      for (let x = 0; x < L; x++) {
        b[o + x] = s / w;
        s += a[o + Math.min(L - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < L; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += b[Math.min(L - 1, Math.max(0, y)) * L + x];
      for (let y = 0; y < L; y++) {
        a[y * L + x] = s / w;
        s += b[Math.min(L - 1, y + r + 1) * L + x] - b[Math.max(0, y - r) * L + x];
      }
    }
  }
  return a;
}

// Nur aus den Gesichtspunkten: wie direkt zeigt jede Stelle zur Kamera (grobe Auflösung)
function facingField(lm0, f) {
  const lm = extendLm(lm0);
  const L = MAP_SIZE / LOWF, F = new Float32Array(L * L);
  for (let t = 0; t < NT; t++) {
    if (f[t] < MIN_FACING) continue;
    let inside = true;
    for (let k = 0; k < 3 && inside; k++) {
      const i = TRIX[3 * t + k], x = lm[3 * i], y = lm[3 * i + 1];
      if (x < 0 || x > 1 || y < 0 || y > 1) inside = false; // Stelle liegt außerhalb des Fotos
    }
    if (!inside) continue;
    const [a, b, c, d, e, g] = triUV(t, L), v = f[t];
    rasterTriangle(a, b, c, d, e, g, L, (p) => { F[p] = v; });
  }
  return F;
}

// Karte aus den Fotos eines Zeitpunkts bauen.
// photos: [{ id, angle, lm, aspect, load: () => Promise<Canvas> } | { …, canvas }]
// Die Fotos werden nacheinander geladen und gleich wieder freigegeben (Speicher auf dem iPhone).
// → { imageData, gains, exposure, coverage }
export async function composeMap(photos, { normalize = true } = {}) {
  const M = MAP_SIZE, N = M * M, L = M / LOWF, LL = L * L, FULL = LOWF * LOWF;
  if (!photos.length) return null;
  // Frontfoto zuerst: Es ist die Bezugsgröße für Helligkeit und Farbe
  const order = [...photos].sort((a, b) => (b.angle === 'vorne') - (a.angle === 'vorne'));
  const Y = makeYielder();
  const tick = async () => { if (Y.due()) await Y.pause(); };

  // 1) Auswahl aus der Geometrie: welches Foto zeigt welche Stelle (grobe Auflösung)
  const lay = [];
  for (const p of order) {
    let aspect = p.aspect || (p.canvas ? p.canvas.width / p.canvas.height : 0), own = null;
    if (!aspect) { own = await p.load(); aspect = own.width / own.height; }
    const F = facingField(p.lm, facingPerTriangle(p.lm, aspect, 1));
    // stark geglättet, damit nicht Dreieck für Dreieck das Foto wechselt
    const Q = boxBlur(F.slice(), L, R_SEL, 3);
    if (p.angle === 'vorne') for (let q = 0; q < LL; q++) Q[q] += FRONT_BIAS;
    lay.push({ p, own, F, Q });
    await tick();
  }
  // 2) 3.9.6: alle Fotos abwickeln und messen, wie viele Einzelheiten jedes an jeder Stelle zeigt.
  // Die Seitenfotos sind oft unschärfer als das Frontfoto (Drehen, Wackeln) – dann nimmt die Karte
  // an den Wangen das Frontfoto, solange es die Stelle noch gut zeigt.
  const T = { load: 0, unwrap: 0, detail: 0, low: 0, high: 0 };
  let t0 = performance.now();
  for (const l of lay) {
    await captureIdle();
    t0 = performance.now();
    const can = l.p.canvas || l.own || await l.p.load();
    T.load += performance.now() - t0; t0 = performance.now();
    await tick();
    l.U = await unwrap(can, l.p.lm, facingPerTriangle(l.p.lm, can.width, can.height), Y);
    if (can !== l.p.canvas) release(can); // selbst geladene Fotos gleich freigeben
    l.own = null;
    T.unwrap += performance.now() - t0; t0 = performance.now();
    l.E = await detailField(l.U.rgba, l.U.cov, Y);
    T.detail += performance.now() - t0;
  }
  if (lay.length > 1) {
    const G = MAP_SIZE / DET_B, GG = G * G, k = L / G;
    const Emax = new Float32Array(GG);
    for (const l of lay) for (let g = 0; g < GG; g++) if (l.E[g] > Emax[g]) Emax[g] = l.E[g];
    for (const l of lay) {
      const D = new Float32Array(GG);
      for (let g = 0; g < GG; g++) if (l.E[g] > 0 && Emax[g] > 0) D[g] = Math.max(-1.5, Math.log(l.E[g] / Emax[g]));
      boxBlur(D, G, 3, 2);
      for (let q = 0; q < LL; q++) l.Q[q] += DETAIL_W * D[Math.floor((q / L | 0) / k) * G + Math.floor((q % L) / k)];
      await tick();
    }
  }
  const Qmax = new Float32Array(LL).fill(-1);
  for (const l of lay) for (let q = 0; q < LL; q++) if (l.F[q] > 0 && l.Q[q] > Qmax[q]) Qmax[q] = l.Q[q];
  const selSum = new Float32Array(LL);
  for (const l of lay) {
    const sel = new Float32Array(LL);
    for (let q = 0; q < LL; q++) if (l.F[q] > 0) { sel[q] = Math.exp((l.Q[q] - Qmax[q]) / TAU); selSum[q] += sel[q]; }
    l.sel = sel;
  }
  for (const l of lay) {
    for (let q = 0; q < LL; q++) if (selSum[q] > 0) l.sel[q] /= selSum[q];
    // dieselbe Auswahl für beide Ebenen: feine Einzelheiten mit schmalem, Helligkeit mit breitem Übergang
    l.wH = boxBlur(l.sel.slice(), L, 1, 2);
    l.wL = boxBlur(l.sel, L, R_LOW, 3);
    await tick();
  }

  // Bilinear von grob (L) auf fein (M): Spalten-Indizes einmal vorberechnen
  const X0 = new Int32Array(M), X1 = new Int32Array(M), TX = new Float32Array(M);
  for (let x = 0; x < M; x++) {
    const fx = (x + 0.5) / LOWF - 0.5;
    let x0 = Math.floor(fx), tx = fx - x0;
    if (x0 < 0) { x0 = 0; tx = 0; }
    X0[x] = x0; X1[x] = Math.min(L - 1, x0 + 1); TX[x] = tx;
  }
  const rowOf = (y) => {
    const fy = (y + 0.5) / LOWF - 0.5;
    let y0 = Math.floor(fy), ty = fy - y0;
    if (y0 < 0) { y0 = 0; ty = 0; }
    return [y0 * L, Math.min(L - 1, y0 + 1) * L, ty];
  };

  // 3) Fotos nacheinander: grobe Ebene bilden, feine Einzelheiten aufsummieren
  const acc = new Float32Array(3 * N), WH = new Float32Array(N);
  let ref = null;
  for (const l of lay) {
    await captureIdle();
    t0 = performance.now();
    const { rgba, cov, sr, sg, sb, cnt } = l.U;
    l.U = null; // nach diesem Foto freigeben
    // Helligkeit/Farbe an das Frontfoto angleichen – dort, wo beide Fotos die Stelle gut zeigen
    let gain = [1, 1, 1];
    if (!ref) ref = { sr: sr.slice(), sg: sg.slice(), sb: sb.slice(), cnt: cnt.slice(), F: l.F };
    else {
      const a = [0, 0, 0], b = [0, 0, 0];
      let n = 0;
      for (let q = 0; q < LL; q++) {
        if (ref.cnt[q] < FULL || cnt[q] < FULL || ref.F[q] < 0.55 || l.F[q] < 0.35) continue;
        a[0] += ref.sr[q]; a[1] += ref.sg[q]; a[2] += ref.sb[q];
        b[0] += sr[q]; b[1] += sg[q]; b[2] += sb[q];
        n++;
      }
      if (n > 120) gain = a.map((v, c) => Math.min(1.4, Math.max(0.7, v / Math.max(1, b[c]))));
    }
    l.gain = gain;
    // örtlicher Ausgleich (3.4.1): Licht fällt nach dem Drehen anders aufs Gesicht. Wo Front- und
    // Seitenfoto die Haut beide gut zeigen, wird die Helligkeit weich an das Frontfoto angepasst;
    // weiter weg geht der Ausgleich in den gemeinsamen Faktor über.
    const G = [new Float32Array(LL).fill(gain[0]), new Float32Array(LL).fill(gain[1]), new Float32Array(LL).fill(gain[2])];
    if (ref.F !== l.F) {
      const m = new Float32Array(LL);
      for (let q = 0; q < LL; q++) m[q] = ref.cnt[q] === FULL && cnt[q] === FULL && ref.F[q] >= 0.35 && l.F[q] >= 0.35 ? 1 : 0;
      const Mb = boxBlur(m.slice(), L, R_GAIN, 3);
      const rs = [ref.sr, ref.sg, ref.sb], ls = [sr, sg, sb];
      for (let c = 0; c < 3; c++) {
        const A = new Float32Array(LL), B = new Float32Array(LL);
        for (let q = 0; q < LL; q++) if (m[q]) { A[q] = rs[c][q]; B[q] = ls[c][q]; }
        boxBlur(A, L, R_GAIN, 3); boxBlur(B, L, R_GAIN, 3);
        await tick();
        for (let q = 0; q < LL; q++) {
          if (!(B[q] > 1) || !(Mb[q] > 1e-3)) continue;
          const loc = Math.min(1.6, Math.max(0.6, A[q] / B[q])), t = Math.min(1, Mb[q] / 0.15);
          G[c][q] = t * loc + (1 - t) * gain[c];
        }
      }
    }
    // grobe Ebene (weichgezeichnet, nur aus abgedeckten Pixeln)
    await tick();
    const cb = boxBlur(cnt.slice(), L, R_LOW, 3);
    const lr = boxBlur(sr, L, R_LOW, 3), lg = boxBlur(sg, L, R_LOW, 3), lb = boxBlur(sb, L, R_LOW, 3);
    const [G0, G1, G2] = G;
    for (let q = 0; q < LL; q++) {
      if (cb[q] > 1e-3) { const k = 1 / cb[q]; lr[q] *= k * G0[q]; lg[q] *= k * G1[q]; lb[q] *= k * G2[q]; } else lr[q] = lg[q] = lb[q] = 0;
    }
    l.low = [lr, lg, lb];
    l.cnt = cnt;
    T.low += performance.now() - t0; t0 = performance.now();
    // feine Einzelheiten = Foto − grobe Ebene, gewichtet aufsummieren
    const wH = l.wH;
    for (let y = 0; y < M; y++) {
      if ((y & 63) === 0 && Y.due()) await Y.pause();
      const [r0, r1, ty] = rowOf(y), uy = 1 - ty;
      for (let x = 0, p = y * M; x < M; x++, p++) {
        if (!cov[p]) continue;
        const tx = TX[x], ux = 1 - tx, a = r0 + X0[x], b = r0 + X1[x], c = r1 + X0[x], d = r1 + X1[x];
        const w00 = ux * uy, w01 = tx * uy, w10 = ux * ty, w11 = tx * ty;
        let w = wH[a] * w00 + wH[b] * w01 + wH[c] * w10 + wH[d] * w11;
        if (w < 1e-4) w = 1e-4;
        const i = p << 2, j = 3 * p;
        const g0 = G0[a] * w00 + G0[b] * w01 + G0[c] * w10 + G0[d] * w11;
        const g1 = G1[a] * w00 + G1[b] * w01 + G1[c] * w10 + G1[d] * w11;
        const g2 = G2[a] * w00 + G2[b] * w01 + G2[c] * w10 + G2[d] * w11;
        acc[j] += w * (rgba[i] * g0 - (lr[a] * w00 + lr[b] * w01 + lr[c] * w10 + lr[d] * w11));
        acc[j + 1] += w * (rgba[i + 1] * g1 - (lg[a] * w00 + lg[b] * w01 + lg[c] * w10 + lg[d] * w11));
        acc[j + 2] += w * (rgba[i + 2] * g2 - (lb[a] * w00 + lb[b] * w01 + lb[c] * w10 + lb[d] * w11));
        WH[p] += w;
      }
    }
    T.high += performance.now() - t0;
  }
  t0 = performance.now();

  await tick();
  // 4) grobe Ebene: gleiche Auswahl, breiter überblendet
  const LR = new Float32Array(LL), LG = new Float32Array(LL), LB = new Float32Array(LL), LW = new Float32Array(LL);
  for (const l of lay) {
    const [lr, lg, lb] = l.low;
    for (let q = 0; q < LL; q++) {
      if (!l.cnt[q]) continue;
      const w = (l.wL[q] + 1e-6) * (l.cnt[q] / FULL);
      LR[q] += w * lr[q]; LG[q] += w * lg[q]; LB[q] += w * lb[q]; LW[q] += w;
    }
  }
  for (let q = 0; q < LL; q++) if (LW[q] > 0) { LR[q] /= LW[q]; LG[q] /= LW[q]; LB[q] /= LW[q]; }
  // Lücken am Rand mit Nachbarwerten füllen (für die Interpolation)
  for (let it = 0; it < 3; it++) {
    const fill = [];
    for (let q = 0; q < LL; q++) {
      if (LW[q] > 0) continue;
      const x = q % L, y = (q / L) | 0;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= L || ny >= L) continue;
        const o = ny * L + nx;
        if (LW[o] > 0) { r += LR[o]; g += LG[o]; b += LB[o]; n++; }
      }
      if (n) fill.push(q, r / n, g / n, b / n);
    }
    for (let i = 0; i < fill.length; i += 4) { const q = fill[i]; LR[q] = fill[i + 1]; LG[q] = fill[i + 2]; LB[q] = fill[i + 3]; LW[q] = 1e-9; }
  }

  // Anteil je Foto an der Karte (zur Kontrolle im Protokoll)
  const share = {};
  {
    let tot = 0;
    const got = lay.map(() => 0);
    for (let q = 0; q < LL; q++) {
      let any = false;
      lay.forEach((l, i) => { if (l.cnt[q]) { any = true; got[i] += l.sel[q]; } });
      if (any) tot++;
    }
    lay.forEach((l, i) => { share[l.p.angle] = tot ? Math.round(got[i] / tot * 100) : 0; });
  }

  // 5) zusammensetzen: grobe Ebene + feine Einzelheiten
  const out = new ImageData(M, M);
  const o = out.data;
  const mask = zoneMask();
  let covered = 0;
  await tick();
  for (let y = 0; y < M; y++) {
    if ((y & 63) === 0 && Y.due()) await Y.pause();
    const [r0, r1, ty] = rowOf(y);
    for (let x = 0; x < M; x++) {
      const p = y * M + x;
      if (mask[p] === -2) { o[4 * p] = o[4 * p + 1] = o[4 * p + 2] = o[4 * p + 3] = 255; continue; }
      o[4 * p + 3] = 255;
      if (!(WH[p] > 0)) continue; // nicht abgedeckt → schwarz
      const tx = TX[x], a = r0 + X0[x], b = r0 + X1[x], c = r1 + X0[x], d = r1 + X1[x];
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      const k = 1 / WH[p];
      o[4 * p] = LR[a] * w00 + LR[b] * w01 + LR[c] * w10 + LR[d] * w11 + acc[3 * p] * k;
      o[4 * p + 1] = LG[a] * w00 + LG[b] * w01 + LG[c] * w10 + LG[d] * w11 + acc[3 * p + 1] * k;
      o[4 * p + 2] = LB[a] * w00 + LB[b] * w01 + LB[c] * w10 + LB[d] * w11 + acc[3 * p + 2] * k;
      covered++;
    }
  }
  await tick();
  const exposure = normalize ? await normalizeExposure(out, mask, Y) : 1;
  T.final = performance.now() - t0;
  return {
    imageData: out, exposure: Math.round(exposure * 1000) / 1000, ms: Object.fromEntries(Object.entries(T).map(([k, v]) => [k, Math.round(v)])), share,
    gains: Object.fromEntries(lay.map((l) => [l.p.angle, l.gain.map((x) => Math.round(x * 1000) / 1000)])), coverage: covered / N,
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
async function normalizeExposure(out, mask, Y) {
  const o = out.data, N = MAP_SIZE * MAP_SIZE, ys = [];
  const calm = new Set([ZONE_KEYS.indexOf('stirn'), ZONE_KEYS.indexOf('wange_r'), ZONE_KEYS.indexOf('wange_l')]);
  for (let p = 0; p < N; p += 3) {
    if ((p & 131071) < 3 && Y.due()) await Y.pause();
    if (!calm.has(mask[p])) continue;
    const r = o[4 * p], g = o[4 * p + 1], b = o[4 * p + 2];
    if (r + g + b < 45 || Math.max(r, g, b) >= 250) continue;
    ys.push(0.2126 * LIN[r] + 0.7152 * LIN[g] + 0.0722 * LIN[b]);
  }
  if (ys.length < 500) return 1;
  const k = Math.min(2, Math.max(0.5, TARGET_Y / median(ys)));
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = toSRGB(LIN[v] * k);
  if (Y.due()) await Y.pause();
  for (let p = 0; p < N; p++) {
    if ((p & 131071) === 0 && Y.due()) await Y.pause();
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
export async function measureMap(imageData, { wantSamples = false } = {}) {
  const M = MAP_SIZE, d = imageData.data, mask = zoneMask();
  const Y = makeYielder();
  const za = ZONE_KEYS.map(() => []), zl = ZONE_KEYS.map(() => []);
  const zp = ZONE_KEYS.map(() => [0, 0, 0]);
  const G = GRID, cell = M / G;
  const ga = new Float32Array(G * G), gl = new Float32Array(G * G), gp1 = new Float32Array(G * G), gp2 = new Float32Array(G * G), gn = new Uint16Array(G * G);
  const samples = [];
  const S = MEAS_STEP;
  for (let y = 0; y < M; y += S) {
    if (Y.due()) await Y.pause();
    for (let x = 0; x < M; x += S) {
      const p = y * M + x;
      if (!valid(d, p, mask)) continue;
      const r = LIN[d[4 * p]], g = LIN[d[4 * p + 1]], b = LIN[d[4 * p + 2]];
      const [L, a] = labLin(r, g, b);
      const [p1, p2] = odPlane(r, g, b);
      const z = mask[p];
      if (((x + y) / S) % 2 === 0) { za[z].push(a); zl[z].push(L); }
      zp[z][0] += p1; zp[z][1] += p2; zp[z][2]++;
      const gi = Math.floor(y / cell) * G + Math.floor(x / cell);
      ga[gi] += a; gl[gi] += L; gp1[gi] += p1; gp2[gi] += p2; gn[gi]++;
      if (wantSamples && (x % SAMPLE_STEP === 0) && (y % SAMPLE_STEP === 0)) samples.push(p1, p2);
    }
  }
  const minN = (cell / S) * (cell / S) * 0.3;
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
    const data = ctx.getImageData(0, 0, MAP_SIZE, MAP_SIZE);
    release(c);
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function imageDataToBlob(imageData, q = 0.92) {
  const c = canvas(imageData.width, imageData.height);
  c.getContext('2d').putImageData(imageData, 0, 0);
  return new Promise((r) => c.toBlob((b) => { release(c); r(b); }, 'image/jpeg', q));
}
