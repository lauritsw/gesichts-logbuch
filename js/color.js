// Farbmessung: sRGB → CIELAB (a* = Rot-Grün, L* = Helligkeit) und Trennung in
// Blutfarbstoff (Hämoglobin) und Pigment (Melanin) nach Tsumura et al.:
// optische Dichte −ln(RGB), Schattierung entfernen (Richtung (1,1,1)),
// dann mit unabhängiger Komponentenanalyse (ICA) die beiden Farbrichtungen finden.

export const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const D = 6 / 29, D3 = D * D * D, K = 1 / (3 * D * D);
function f(t) { return t > D3 ? Math.cbrt(t) : t * K + 4 / 29; }

// Lineares RGB → [L*, a*, b*] (D65)
export function labLin(r, g, b) {
  const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const Y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const Z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
  const fx = f(X), fy = f(Y), fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// Optische Dichte in der Ebene ohne Schattierung (zwei Koordinaten)
const S2 = Math.SQRT2, S6 = Math.sqrt(6);
export function odPlane(r, g, b) {
  const R = -Math.log(Math.max(r, 1e-4)), G = -Math.log(Math.max(g, 1e-4)), B = -Math.log(Math.max(b, 1e-4));
  return [(R - G) / S2, (R + G - 2 * B) / S6];
}
// Richtung in der Ebene → Kanalunterschiede (R, G, B mit Summe 0)
function planeToRGB(p) {
  return [p[0] / S2 + p[1] / S6, -p[0] / S2 + p[1] / S6, -2 * p[1] / S6];
}

// ICA für zwei Komponenten: weißen, dann die Drehung suchen, die die
// Nicht-Gaußförmigkeit (Negentropie, log cosh) maximiert.
export function chromophoreVectors(samples) {
  const n = samples.length / 2;
  if (n < 500) return null;
  let m1 = 0, m2 = 0;
  for (let i = 0; i < n; i++) { m1 += samples[2 * i]; m2 += samples[2 * i + 1]; }
  m1 /= n; m2 /= n;
  let c11 = 0, c12 = 0, c22 = 0;
  for (let i = 0; i < n; i++) {
    const x = samples[2 * i] - m1, y = samples[2 * i + 1] - m2;
    c11 += x * x; c12 += x * y; c22 += y * y;
  }
  c11 /= n; c12 /= n; c22 /= n;
  const tr = c11 + c22, det = c11 * c22 - c12 * c12;
  const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  if (l2 <= 1e-12) return null;
  let e1 = Math.abs(c12) > 1e-12 ? [l1 - c22, c12] : (c11 >= c22 ? [1, 0] : [0, 1]);
  const ne = Math.hypot(e1[0], e1[1]); e1 = [e1[0] / ne, e1[1] / ne];
  const e2 = [-e1[1], e1[0]];
  // Weißungsmatrix V = diag(1/√l) · Eᵀ
  const V = [[e1[0] / Math.sqrt(l1), e1[1] / Math.sqrt(l1)], [e2[0] / Math.sqrt(l2), e2[1] / Math.sqrt(l2)]];
  const step = Math.max(1, Math.floor(n / 4000));
  const zs = [];
  for (let i = 0; i < n; i += step) {
    const x = samples[2 * i] - m1, y = samples[2 * i + 1] - m2;
    zs.push(V[0][0] * x + V[0][1] * y, V[1][0] * x + V[1][1] * y);
  }
  const EG = 0.3746; // E[log cosh] einer Standardnormalverteilung
  let best = -1, bestT = 0;
  for (let k = 0; k < 180; k++) {
    const t = (k / 180) * (Math.PI / 2);
    const c = Math.cos(t), s = Math.sin(t);
    let g1 = 0, g2 = 0;
    for (let i = 0; i < zs.length; i += 2) {
      const y1 = c * zs[i] + s * zs[i + 1], y2 = -s * zs[i] + c * zs[i + 1];
      g1 += Math.log(Math.cosh(y1)); g2 += Math.log(Math.cosh(y2));
    }
    const m = zs.length / 2;
    const J = (g1 / m - EG) ** 2 + (g2 / m - EG) ** 2;
    if (J > best) { best = J; bestT = t; }
  }
  const c = Math.cos(bestT), s = Math.sin(bestT);
  // Entmischung W = R·V, Mischung A = W⁻¹ = V⁻¹·Rᵀ; Spalten von A = Farbrichtungen
  const Vi = [[e1[0] * Math.sqrt(l1), e2[0] * Math.sqrt(l2)], [e1[1] * Math.sqrt(l1), e2[1] * Math.sqrt(l2)]];
  const Rt = [[c, -s], [s, c]];
  const A = [
    [Vi[0][0] * Rt[0][0] + Vi[0][1] * Rt[1][0], Vi[0][0] * Rt[0][1] + Vi[0][1] * Rt[1][1]],
    [Vi[1][0] * Rt[0][0] + Vi[1][1] * Rt[1][0], Vi[1][0] * Rt[0][1] + Vi[1][1] * Rt[1][1]],
  ];
  let cols = [[A[0][0], A[1][0]], [A[0][1], A[1][1]]].map((p) => {
    const n2 = Math.hypot(p[0], p[1]);
    let q = [p[0] / n2, p[1] / n2];
    const rgb = planeToRGB(q);
    if (rgb[1] - rgb[0] < 0) q = [-q[0], -q[1]]; // Absorption im Grün positiv
    const d = planeToRGB(q);
    return { p: q, gb: d[1] - d[2] };
  });
  // Hämoglobin absorbiert Grün deutlich stärker als Blau, Melanin umgekehrt
  cols.sort((a, b) => b.gb - a.gb);
  const hem = cols[0].p, mel = cols[1].p;
  const angle = Math.acos(Math.min(1, Math.abs(hem[0] * mel[0] + hem[1] * mel[1]))) * 180 / Math.PI;
  if (angle < 15) return null;
  return { hem, mel, angle: Math.round(angle) };
}

// Anteile aus einem Punkt der Ebene: p = cm·mel + ch·hem
export function chromophores(p1, p2, vec) {
  const { hem, mel } = vec;
  const det = mel[0] * hem[1] - hem[0] * mel[1];
  if (Math.abs(det) < 1e-9) return null;
  return {
    mel: (p1 * hem[1] - hem[0] * p2) / det,
    hem: (mel[0] * p2 - p1 * mel[1]) / det,
  };
}

// ---------- Statistik ----------
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function mean(a) { return a.reduce((s, x) => s + x, 0) / a.length; }
export function median(a) {
  if (!a.length) return NaN;
  // 3.8: große Listen als Zahlenfeld sortieren (gleiches Ergebnis, ein Vielfaches schneller)
  const s = a.length > 64 && !a.some(Number.isNaN) ? Float64Array.from(a).sort() : [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export function mad(a) {
  const m = median(a);
  return median(a.map((x) => Math.abs(x - m))) * 1.4826;
}

// Prozentänderung der Mittelwerte mit 95-%-Bereich (Bootstrap, fester Startwert)
export function pctChange(before, after, iters = 1000) {
  if (before.length < 2 || after.length < 2) return null;
  const mb = mean(before), ma = mean(after);
  if (Math.abs(mb) < 1e-9) return null;
  const rnd = mulberry32(12345);
  const res = [];
  for (let k = 0; k < iters; k++) {
    let sb = 0, sa = 0;
    for (let i = 0; i < before.length; i++) sb += before[Math.floor(rnd() * before.length)];
    for (let i = 0; i < after.length; i++) sa += after[Math.floor(rnd() * after.length)];
    sb /= before.length; sa /= after.length;
    if (Math.abs(sb) > 1e-9) res.push((sa - sb) / Math.abs(sb) * 100);
  }
  res.sort((x, y) => x - y);
  return {
    pct: (ma - mb) / Math.abs(mb) * 100,
    lo: res[Math.floor(res.length * 0.025)],
    hi: res[Math.floor(res.length * 0.975)],
    nBefore: before.length,
    nAfter: after.length,
  };
}

// Mittelwert mit 95-%-Bereich (Bootstrap)
export function meanCI(a, iters = 1000) {
  if (!a.length) return null;
  const rnd = mulberry32(777);
  const res = [];
  for (let k = 0; k < iters; k++) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[Math.floor(rnd() * a.length)];
    res.push(s / a.length);
  }
  res.sort((x, y) => x - y);
  return { mean: mean(a), lo: res[Math.floor(iters * 0.025)], hi: res[Math.floor(iters * 0.975)], n: a.length };
}
