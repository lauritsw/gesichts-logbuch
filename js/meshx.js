// 3.9.6: Gesichtsnetz mit oberer Stirn. Das MediaPipe-Netz endet mitten auf der Stirn (Punkt 10);
// darüber fehlte auf der Karte ein Stück bis zum Haaransatz. Die obere Kante wird deshalb um eine
// Reihe nach oben verlängert: Jeder Randpunkt wird in Richtung „weg von der Reihe darunter“
// fortgesetzt – auf der Vorlage (UV) gerade, auf dem Foto mit der Krümmung der Stirn (die Stirn
// biegt nach hinten, auf dem Foto werden die Abstände nach oben kürzer).
// Die neuen Flächen bekommen in der Zonenmaske den Wert -3: Sie werden angezeigt und können markiert
// werden (Zone Stirn), zählen aber nicht für Rötung, Grundton und Ausrichtung – dort kann je nach
// Haaransatz auch Haar liegen.

import { UV, TRI, TZONE } from './facemesh-data.js';

const TOP = [21, 54, 103, 67, 109, 10, 338, 297, 332, 284, 251];   // obere Randreihe
const ROW2 = [139, 71, 68, 69, 108, 151, 337, 299, 298, 301, 368]; // Reihe darunter
const ROW3 = [34, 156, 70, 66, 107, 9, 336, 296, 300, 383, 264];   // noch eine darunter (Krümmung)
const WEIGHT = [0.5, 0.85, 1, 1, 1, 1, 1, 1, 1, 0.85, 0.5];       // zu den Schläfen hin weniger (Haar)
export const EXT_LAMBDA = 1.1;   // so weit wie der Abstand zur Reihe darunter × 1,1 (bleibt auf der Karte)
export const EXT_ZONE = -3;
const N0 = 468;
export const NVX = N0 + TOP.length;

export const UVX = new Float32Array(NVX * 2);
UVX.set(UV);
TOP.forEach((c, k) => {
  const n = ROW2[k], l = EXT_LAMBDA * WEIGHT[k];
  UVX[2 * (N0 + k)] = UV[2 * c] + l * (UV[2 * c] - UV[2 * n]);
  UVX[2 * (N0 + k) + 1] = UV[2 * c + 1] + l * (UV[2 * c + 1] - UV[2 * n + 1]);
});

// Dreiecke: zwischen zwei Randpunkten und ihren Fortsetzungen je zwei, an den Enden je eins
const extTri = [];
for (let k = 0; k < TOP.length - 1; k++) {
  const a = TOP[k], b = TOP[k + 1], ea = N0 + k, eb = N0 + k + 1;
  extTri.push([a, b, eb], [a, eb, ea]);
}
extTri.push([162, 21, N0], [251, 389, N0 + TOP.length - 1]);
// gleiche Umlaufrichtung wie das übrige Netz (sonst gilt die Fläche als „abgewandt“)
const area = (i, j, k) => (UVX[2 * j] - UVX[2 * i]) * (UVX[2 * k + 1] - UVX[2 * i + 1]) - (UVX[2 * k] - UVX[2 * i]) * (UVX[2 * j + 1] - UVX[2 * i + 1]);
let pos = 0;
for (let t = 0; t < TRI.length / 3; t++) pos += Math.sign(area(TRI[3 * t], TRI[3 * t + 1], TRI[3 * t + 2]));
const want = Math.sign(pos);
for (const t of extTri) if (Math.sign(area(t[0], t[1], t[2])) !== want) [t[1], t[2]] = [t[2], t[1]];

export const TRIX = new Uint16Array(TRI.length + extTri.length * 3);
TRIX.set(TRI);
extTri.forEach((t, i) => TRIX.set(t, TRI.length + 3 * i));
export const NT0 = TRI.length / 3;
export const NTX = TRIX.length / 3;
export const TZX = new Int8Array(NTX);
TZX.set(TZONE);
TZX.fill(EXT_ZONE, NT0);

// Gesichtspunkte eines Fotos (468 × [x, y, z]) → mit den Punkten der oberen Stirn
const cache = new WeakMap();
export function extendLm(lm) {
  if (!lm || lm.length >= NVX * 3) return lm;
  const hit = cache.get(lm);
  if (hit) return hit;
  const out = new Float64Array(NVX * 3);
  for (let i = 0; i < N0 * 3; i++) out[i] = lm[i];
  TOP.forEach((c, k) => {
    const n = ROW2[k], m = ROW3[k], l = EXT_LAMBDA * WEIGHT[k];
    for (let d = 0; d < 3; d++) {
      const d1 = lm[3 * c + d] - lm[3 * n + d], d2 = lm[3 * n + d] - lm[3 * m + d];
      // quadratisch fortgesetzt, die Krümmung aber höchstens so stark, dass der Schritt nicht unter
      // die Hälfte des geraden fällt (unruhige Punkte sollen nichts verbiegen)
      let curv = (l * (l + 1) / 2) * (d1 - d2);
      const lin = l * d1;
      if (Math.abs(curv) > 0.5 * Math.abs(lin)) curv = Math.sign(curv) * 0.5 * Math.abs(lin);
      out[3 * (N0 + k) + d] = lm[3 * c + d] + lin + curv;
    }
  });
  if (typeof lm === 'object') cache.set(lm, out);
  return out;
}
