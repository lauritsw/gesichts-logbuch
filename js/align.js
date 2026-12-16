// Karten verschiedener Tage aufeinander ausrichten (3.5.0).
// Jede Karte wird nur über die Gesichtspunkte (MediaPipe) auf die Vorlage gelegt; diese liegen
// auf jedem Foto ein paar Millimeter anders. Darum wird jede neue Karte zusätzlich an einer festen
// Bezugskarte ausgerichtet: Blockvergleich (normierte Kreuzkorrelation) auf den feinen
// Bildanteilen – Brauen, Augen, Nasenlöcher, Mund, Muttermale, Pickelmale, Barthaare – grob in
// ¼ und fein in ½ der Kartenauflösung, daraus ein glattes Verschiebungsfeld.
// Geringe Übereinstimmung, wenig Struktur oder Ausreißer zählen nicht; ohne klare Verbesserung
// bleibt die Karte unverändert.

import { makeYielder } from './util.js';

const L = 512;            // Arbeitsauflösung
const G = 32;             // Gitter des Verschiebungsfelds (32 × 32)
const STEP = L / G;       // 16 px
const R2 = 12, S2 = 3;    // Fenster-Radius / Suchweite bei 512
const R1 = 6, S1 = 8;     // bei 256 (Suchweite ±8 → ±64 Kartenpixel)
const MAXD = 24;          // höchstens so weit verschieben (px bei 512 ≈ 5 % der Karte)
const MAXR = 8;           // örtliche Abweichung von der affinen Abbildung höchstens (px bei 512)
const MIN_NCC = 0.4;
const SIGMA = 2.2;        // Glättung des Felds (Gitterzellen)

function blur(a, n, r) { // Kastenfilter, 2 Durchgänge
  const b = new Float32Array(a.length), w = 2 * r + 1;
  for (let it = 0; it < 2; it++) {
    for (let y = 0; y < n; y++) {
      const o = y * n;
      let s = 0;
      for (let x = -r; x <= r; x++) s += a[o + Math.min(n - 1, Math.max(0, x))];
      for (let x = 0; x < n; x++) { b[o + x] = s / w; s += a[o + Math.min(n - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += b[Math.min(n - 1, Math.max(0, y)) * n + x];
      for (let y = 0; y < n; y++) { a[y * n + x] = s / w; s += b[Math.min(n - 1, y + r + 1) * n + x] - b[Math.max(0, y - r) * n + x]; }
    }
  }
  return a;
}

// Helligkeit in 512 × 512 (nur Haut-/Gesichtspixel), dann feine Anteile (Hochpass)
function features(img, mask) {
  const M = img.width, k = M / L, d = img.data;
  const Y = new Float32Array(L * L), V = new Float32Array(L * L);
  for (let y = 0; y < M; y++) {
    const qy = Math.floor(y / k) * L;
    for (let x = 0; x < M; x++) {
      const p = y * M + x;
      if (mask[p] <= -2) continue; // außerhalb; 3.9.6: obere Stirn (-3) nicht – dort kann Haar liegen
      const r = d[4 * p], g = d[4 * p + 1], b = d[4 * p + 2];
      if (r + g + b <= 45) continue; // nicht abgedeckt
      const q = qy + Math.floor(x / k);
      Y[q] += 0.299 * r + 0.587 * g + 0.114 * b; V[q]++;
    }
  }
  const full = k * k;
  for (let q = 0; q < L * L; q++) { if (V[q] >= full * 0.75) { Y[q] /= V[q]; V[q] = 1; } else { Y[q] = 0; V[q] = 0; } }
  const B = blur(Y.map((y, q) => y * V[q]), L, 6), BV = blur(V.slice(), L, 6);
  const H = new Float32Array(L * L);
  for (let q = 0; q < L * L; q++) if (V[q] && BV[q] > 0.2) H[q] = Y[q] - B[q] / BV[q]; else V[q] = 0;
  return { H, V };
}
function half({ H, V }, n) {
  const m = n / 2, H2 = new Float32Array(m * m), V2 = new Float32Array(m * m);
  for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) {
    let s = 0, c = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const q = (2 * y + j) * n + 2 * x + i; if (V[q]) { s += H[q]; c++; } }
    if (c >= 3) { H2[y * m + x] = s / c; V2[y * m + x] = 1; }
  }
  return { H: H2, V: V2 };
}

// normierte Kreuzkorrelation Fenster (cx,cy) in R gegen (cx+dx,cy+dy) in N
function ncc(R, N, n, cx, cy, dx, dy, rad) {
  let c = 0, sr = 0, sn = 0, srr = 0, snn = 0, srn = 0;
  for (let y = cy - rad; y <= cy + rad; y++) {
    const yn = y + dy;
    if (y < 0 || y >= n || yn < 0 || yn >= n) continue;
    for (let x = cx - rad; x <= cx + rad; x++) {
      const xn = x + dx;
      if (x < 0 || x >= n || xn < 0 || xn >= n) continue;
      const qr = y * n + x, qn = yn * n + xn;
      if (!R.V[qr] || !N.V[qn]) continue;
      const a = R.H[qr], b = N.H[qn];
      c++; sr += a; sn += b; srr += a * a; snn += b * b; srn += a * b;
    }
  }
  const w = (2 * rad + 1) ** 2;
  if (c < w * 0.7) return { v: -1, std: 0 };
  const vr = srr - sr * sr / c, vn = snn - sn * sn / c;
  if (vr <= 1e-6 || vn <= 1e-6) return { v: -1, std: 0 };
  return { v: (srn - sr * sn / c) / Math.sqrt(vr * vn), std: Math.sqrt(vr / c) };
}

function search(R, N, n, cx, cy, rad, x0, y0, s) {
  let best = { v: -2 }, bx = 0, by = 0, sum = 0, cnt = 0;
  const vals = new Map();
  for (let dy = y0 - s; dy <= y0 + s; dy++) for (let dx = x0 - s; dx <= x0 + s; dx++) {
    const r = ncc(R, N, n, cx, cy, dx, dy, rad);
    vals.set(`${dx},${dy}`, r.v);
    if (r.v > -1) { sum += r.v; cnt++; }
    if (r.v > best.v) { best = r; bx = dx; by = dy; }
  }
  // Unterpixel per Parabel
  const at = (dx, dy) => vals.get(`${dx},${dy}`);
  let fx = bx, fy = by;
  const l = at(bx - 1, by), r = at(bx + 1, by), u = at(bx, by - 1), d = at(bx, by + 1);
  if (l != null && r != null && l > -1 && r > -1) { const den = l - 2 * best.v + r; if (den < 0) fx += Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)); }
  if (u != null && d != null && u > -1 && d > -1) { const den = u - 2 * best.v + d; if (den < 0) fy += Math.max(-0.5, Math.min(0.5, 0.5 * (u - d) / den)); }
  return { dx: fx, dy: fy, ix: bx, iy: by, v: best.v, std: best.std || 0, mean: cnt ? sum / cnt : 0 };
}

// Feld (G × G, px bei 512) an Stelle (x, y) in 512er-Koordinaten
function fieldAtPx(F, x, y) {
  const gx = Math.max(0, Math.min(G - 1, x / STEP - 0.5)), gy = Math.max(0, Math.min(G - 1, y / STEP - 0.5));
  const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(G - 1, x0 + 1), y1 = Math.min(G - 1, y0 + 1);
  const tx = gx - x0, ty = gy - y0;
  const f = (a) => (a[y0 * G + x0] * (1 - tx) + a[y0 * G + x1] * tx) * (1 - ty) + (a[y1 * G + x0] * (1 - tx) + a[y1 * G + x1] * tx) * ty;
  return [f(F.dx), f(F.dy)];
}

function warpFeat(N, F) {
  const H = new Float32Array(L * L), V = new Float32Array(L * L);
  for (let y = 0; y < L; y++) for (let x = 0; x < L; x++) {
    const [dx, dy] = fieldAtPx(F, x + 0.5, y + 0.5);
    const sx = Math.round(x + dx), sy = Math.round(y + dy);
    if (sx < 0 || sy < 0 || sx >= L || sy >= L) continue;
    const q = sy * L + sx;
    if (N.V[q]) { H[y * L + x] = N.H[q]; V[y * L + x] = 1; }
  }
  return { H, V };
}
function globalNcc(R, N) {
  let c = 0, sr = 0, sn = 0, srr = 0, snn = 0, srn = 0;
  for (let q = 0; q < L * L; q++) {
    if (!R.V[q] || !N.V[q]) continue;
    const a = R.H[q], b = N.H[q];
    c++; sr += a; sn += b; srr += a * a; snn += b * b; srn += a * b;
  }
  if (c < 1000) return 0;
  return (srn - sr * sn / c) / Math.sqrt(Math.max(1e-9, (srr - sr * sr / c) * (snn - sn * sn / c)));
}

// robuste affine Abbildung (x,y) → Verschiebung aus Blockvektoren (gewichtete kleinste Quadrate,
// mehrfach mit abnehmender Toleranz) → { a: [6 Werte], inl }
function fitAffine(vec) {
  let w = vec.map((v) => v.w);
  let A = null;
  for (const tol of [12, 6, 3.5]) {
    // Normalgleichungen für dx = a0 + a1 x + a2 y, dy = a3 + a4 x + a5 y
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    vec.forEach((v, k) => {
      if (!w[k]) return;
      const f = [1, v.x / L - 0.5, v.y / L - 0.5];
      for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) S[i][j] += w[k] * f[i] * f[j]; bx[i] += w[k] * f[i] * v.dx; by[i] += w[k] * f[i] * v.dy; }
    });
    const solve = (b) => { // 3×3 Gauß
      const m = S.map((r, i) => [...r, b[i]]);
      for (let i = 0; i < 3; i++) {
        let piv = i;
        for (let r = i + 1; r < 3; r++) if (Math.abs(m[r][i]) > Math.abs(m[piv][i])) piv = r;
        [m[i], m[piv]] = [m[piv], m[i]];
        if (Math.abs(m[i][i]) < 1e-9) return null;
        for (let r = 0; r < 3; r++) if (r !== i) { const f = m[r][i] / m[i][i]; for (let c = i; c < 4; c++) m[r][c] -= f * m[i][c]; }
      }
      return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
    };
    const ax = solve(bx), ay = solve(by);
    if (!ax || !ay) break;
    A = [...ax, ...ay];
    w = vec.map((v) => {
      const [px, py] = affAt(A, v.x, v.y);
      return Math.hypot(v.dx - px, v.dy - py) <= tol ? v.w : 0;
    });
  }
  return { a: A, inl: w.filter(Boolean).length };
}
function affAt(A, x, y) {
  const fx = x / L - 0.5, fy = y / L - 0.5;
  return [A[0] + A[1] * fx + A[2] * fy, A[3] + A[4] * fx + A[5] * fy];
}

// → { field: { n, dx, dy } (Anteile der Kartenbreite) | null, before, after, used, blocks, mean }
// 1) grob (256): Blockvergleich ±8 → robuste affine Abbildung (ganzes Gesicht verschoben,
//    größer/kleiner, gedreht); 2) fein (512): je Block ±3 um die affine Vorhersage → örtliche
//    Abweichungen, geglättet und auf ±8 px (512) begrenzt.
export async function alignToRef(img, refImg, mask) {
  const t0 = performance.now();
  // 3.8: in Stücken rechnen, damit die App dazwischen reagiert
  const Y = makeYielder();
  const tick = async () => { if (Y.due()) await Y.pause(); };
  const R2f = features(refImg, mask);
  await tick();
  const N2f = features(img, mask);
  await tick();
  const R1f = half(R2f, L), N1f = half(N2f, L);
  const res = { field: null, before: 0, after: 0, used: false, blocks: 0, mean: 0, ms: 0 };
  const centers = [];
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const cx = i * STEP + STEP / 2, cy = j * STEP + STEP / 2;
    if (R2f.V[cy * L + cx]) centers.push([i, j, cx, cy]);
  }
  // 1) grob
  const coarse = [];
  for (const [i, j, cx, cy] of centers) {
    await tick();
    const a = search(R1f, N1f, L / 2, cx / 2, cy / 2, R1, 0, 0, S1);
    if (a.v < MIN_NCC || a.std < 1 || a.v - a.mean < 0.12) continue;
    coarse.push({ i, j, x: cx, y: cy, dx: a.dx * 2, dy: a.dy * 2, w: (a.v - 0.3) * Math.min(a.std, 8) });
  }
  if (coarse.length < 12) { res.ms = Math.round(performance.now() - t0); return res; }
  const aff = fitAffine(coarse);
  if (!aff.a || aff.inl < 10) { res.ms = Math.round(performance.now() - t0); return res; }
  // 2) fein um die affine Vorhersage
  const vec = [];
  for (const [i, j, cx, cy] of centers) {
    await tick();
    const [px, py] = affAt(aff.a, cx, cy);
    const b = search(R2f, N2f, L, cx, cy, R2, Math.round(px), Math.round(py), S2 + 1);
    if (b.v < MIN_NCC || b.std < 1.2 || b.v - b.mean < 0.1) continue;
    const rx = b.dx - px, ry = b.dy - py;
    if (Math.hypot(rx, ry) > MAXR) continue;
    vec.push({ i, j, rx, ry, w: (b.v - 0.3) * Math.min(b.std, 8) });
  }
  // Ausreißer: deutlich anders als die Nachbarn
  const ok = vec.filter((v) => {
    const nb = vec.filter((u) => u !== v && Math.abs(u.i - v.i) <= 3 && Math.abs(u.j - v.j) <= 3);
    if (nb.length < 3) return false;
    const med = (k) => { const s = nb.map((u) => u[k]).sort((a, b) => a - b); return s[s.length >> 1]; };
    return Math.hypot(v.rx - med('rx'), v.ry - med('ry')) <= 2.5;
  });
  res.blocks = ok.length;
  const F = { dx: new Float32Array(G * G), dy: new Float32Array(G * G) };
  const lam = 0.3;
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    let sx = 0, sy = 0, sw = lam; // ohne Stützstellen: nur die affine Abbildung
    for (const v of ok) {
      const d2 = (v.i - i) ** 2 + (v.j - j) ** 2;
      if (d2 > 9 * SIGMA * SIGMA) continue;
      const w = v.w * Math.exp(-d2 / (2 * SIGMA * SIGMA));
      sx += w * v.rx; sy += w * v.ry; sw += w;
    }
    let rx = sx / sw, ry = sy / sw;
    const m = Math.hypot(rx, ry);
    if (m > MAXR) { rx *= MAXR / m; ry *= MAXR / m; }
    const [px, py] = affAt(aff.a, i * STEP + STEP / 2, j * STEP + STEP / 2);
    let dx = px + rx, dy = py + ry;
    const t = Math.hypot(dx, dy);
    if (t > MAXD) { dx *= MAXD / t; dy *= MAXD / t; }
    F.dx[j * G + i] = dx; F.dy[j * G + i] = dy;
  }
  await tick();
  res.before = globalNcc(R2f, N2f);
  await tick();
  res.after = globalNcc(R2f, warpFeat(N2f, F));
  res.used = res.after > res.before + 0.005;
  let ms = 0;
  for (let q = 0; q < G * G; q++) ms += Math.hypot(F.dx[q], F.dy[q]);
  res.mean = ms / (G * G) / L; // Anteil der Kartenbreite
  if (res.used) {
    res.field = {
      n: G,
      dx: Array.from(F.dx, (x) => Math.round(x / L * 1e5) / 1e5),
      dy: Array.from(F.dy, (x) => Math.round(x / L * 1e5) / 1e5),
    };
  }
  res.ms = Math.round(performance.now() - t0);
  return res;
}

// Verschiebung (Anteile) an Kartenstelle (u, v)
export function fieldAt(field, u, v) {
  if (!field) return [0, 0];
  const n = field.n || G, st = 1 / n;
  const gx = Math.max(0, Math.min(n - 1, u / st - 0.5)), gy = Math.max(0, Math.min(n - 1, v / st - 0.5));
  const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1);
  const tx = gx - x0, ty = gy - y0;
  const f = (a) => (a[y0 * n + x0] * (1 - tx) + a[y0 * n + x1] * tx) * (1 - ty) + (a[y1 * n + x0] * (1 - tx) + a[y1 * n + x1] * tx) * ty;
  return [f(field.dx), f(field.dy)];
}

// Stelle (u, v) der unausgerichteten Karte → Stelle auf der ausgerichteten Karte
// (ausgerichtet A(x) = N(x + D(x)) → x = p − D(x), per Fixpunkt-Iteration)
export function toRefFrame(field, u, v) {
  if (!field) return { u, v };
  let x = u, y = v;
  for (let it = 0; it < 4; it++) { const [dx, dy] = fieldAt(field, x, y); x = u - dx; y = v - dy; }
  return { u: x, v: y };
}

// Karte verschieben: A(x) = N(x + D(x)), bilinear; an nicht abgedeckten Stellen nächster Nachbar
// Catmull-Rom-Gewichte für den Abstand t (0–1) → w[0..3]
function cr(t, w) {
  const t2 = t * t, t3 = t2 * t;
  w[0] = 0.5 * (-t3 + 2 * t2 - t);
  w[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  w[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  w[3] = 0.5 * (t3 - t2);
}
const wx = new Float64Array(4), wy = new Float64Array(4);

export async function warpMap(img, field, mask) {
  const Y = makeYielder();
  const M = img.width, src = img.data, out = new ImageData(M, M), o = out.data;
  const n = field.n || G, k = M / n;
  const DX = Float32Array.from(field.dx, (x) => x * M), DY = Float32Array.from(field.dy, (x) => x * M);
  const covered = (p) => mask[p] !== -2 && src[4 * p] + src[4 * p + 1] + src[4 * p + 2] > 45;
  for (let y = 0; y < M; y++) {
    if ((y & 63) === 0 && Y.due()) await Y.pause();
    const gy = Math.max(0, Math.min(n - 1, (y + 0.5) / k - 0.5));
    const y0 = Math.floor(gy), y1 = Math.min(n - 1, y0 + 1), ty = gy - y0;
    for (let x = 0; x < M; x++) {
      const p = y * M + x;
      if (mask[p] === -2) { o[4 * p] = o[4 * p + 1] = o[4 * p + 2] = o[4 * p + 3] = 255; continue; }
      const gx = Math.max(0, Math.min(n - 1, (x + 0.5) / k - 0.5));
      const x0 = Math.floor(gx), x1 = Math.min(n - 1, x0 + 1), tx = gx - x0;
      const a = y0 * n + x0, b = y0 * n + x1, c = y1 * n + x0, d = y1 * n + x1;
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      const sx = x + DX[a] * w00 + DX[b] * w01 + DX[c] * w10 + DX[d] * w11;
      const sy = y + DY[a] * w00 + DY[b] * w01 + DY[c] * w10 + DY[d] * w11;
      o[4 * p + 3] = 255;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= M - 1 || iy >= M - 1) continue;
      const fx = sx - ix, fy = sy - iy, q = iy * M + ix;
      // 3.9.3: bikubisch (Catmull-Rom) statt bilinear, wo alle 4 × 4 Nachbarn Gesicht sind – bilinear
      // mittelt bei halben Bildpunkten zwei Nachbarn und nimmt der Karte sichtbar Schärfe
      if (ix >= 1 && iy >= 1 && ix < M - 2 && iy < M - 2 && covered(q - M - 1) && covered(q - M + 2) && covered(q + 2 * M - 1) && covered(q + 2 * M + 2)
        && covered(q) && covered(q + 1) && covered(q + M) && covered(q + M + 1)) {
        cr(fx, wx); cr(fy, wy);
        for (let ch = 0; ch < 3; ch++) {
          let acc = 0;
          for (let j = 0; j < 4; j++) {
            const r = 4 * (q + (j - 1) * M - 1) + ch;
            acc += wy[j] * (src[r] * wx[0] + src[r + 4] * wx[1] + src[r + 8] * wx[2] + src[r + 12] * wx[3]);
          }
          o[4 * p + ch] = acc; // Uint8ClampedArray begrenzt auf 0–255
        }
      } else if (covered(q) && covered(q + 1) && covered(q + M) && covered(q + M + 1)) {
        const v00 = (1 - fx) * (1 - fy), v01 = fx * (1 - fy), v10 = (1 - fx) * fy, v11 = fx * fy;
        for (let ch = 0; ch < 3; ch++) {
          o[4 * p + ch] = src[4 * q + ch] * v00 + src[4 * (q + 1) + ch] * v01 + src[4 * (q + M) + ch] * v10 + src[4 * (q + M + 1) + ch] * v11;
        }
      } else {
        const nq = Math.round(sy) * M + Math.round(sx);
        if (covered(nq)) { o[4 * p] = src[4 * nq]; o[4 * p + 1] = src[4 * nq + 1]; o[4 * p + 2] = src[4 * nq + 2]; }
      }
    }
  }
  return out;
}
