// Fotos nach der Aufnahme aufbereiten:
// – Gesichtspunkte auf einer verkleinerten Kopie suchen
// – Schärfe messen, immer im gleichen Maßstab (Gesichtsbreite 600 px), damit Fotos
//   aus verschiedenen Kameras und Abständen vergleichbar sind
// – auf das Gesicht zuschneiden (in voller Auflösung), spart Speicher

const FACE_REF_PX = 600;

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function release(c) { c.width = 0; c.height = 0; } // gibt den Speicher in Safari sofort frei

export async function decode(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
  return { img, url, w: img.naturalWidth, h: img.naturalHeight };
}

export async function blobDims(blob) {
  const d = await decode(blob);
  URL.revokeObjectURL(d.url);
  return { w: d.w, h: d.h };
}

// Varianz des Laplace-Filters auf dem Graubild: groß = scharf, klein = verschwommen
function laplaceVariance(data, w, h) {
  const Y = new Float32Array(w * h);
  for (let i = 0, j = 0; j < w * h; i += 4, j++) Y[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      const v = 4 * Y[k] - Y[k - 1] - Y[k + 1] - Y[k - w] - Y[k + w];
      s += v; s2 += v * v; n++;
    }
  }
  if (!n) return 0;
  const m = s / n;
  // durch die mittlere Helligkeit² geteilt: dunklere Fotos derselben Schärfe ergeben denselben Wert
  let my = 0;
  for (let j = 0; j < Y.length; j++) my += Y[j];
  my /= Y.length;
  return (s2 / n - m * m) / Math.max(100, my * my) * 1e4;
}

function sharpness(img, [x, y, w, h], faceW) {
  const k = FACE_REF_PX / Math.max(1, faceW);
  const tw = Math.max(16, Math.round(w * k)), th = Math.max(16, Math.round(h * k));
  const c = canvas(tw, th);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, x, y, w, h, 0, 0, tw, th);
  const v = laplaceVariance(g.getImageData(0, 0, tw, th).data, tw, th);
  release(c);
  return Math.round(v * 10) / 10;
}

// Ersatz, wenn auf dem Foto kein Gesicht gefunden wird: Punkte aus dem Videobild beim
// Auslösen. Ob Foto und Video gleich gespiegelt sind, ist nicht sicher – darum zählt
// der Bereich, der beide Möglichkeiten abdeckt.
function fromVideoHint(hint, W, H) {
  if (!hint?.lm || !hint.aspect || Math.abs(W / H - hint.aspect) > 0.02) return null;
  const both = (p) => [p, { x: 1 - p.x, y: p.y, z: p.z }];
  return { lm: hint.lm, union: hint.lm.flatMap(both) };
}

// landmarker: Objekt mit detect(canvas) → MediaPipe-Ergebnis (oder null)
// hint: { lm, aspect } Gesichtspunkte aus dem Videobild beim Auslösen (oder null)
// src: Blob (Kamerafoto) oder Canvas (Videobild in voller Größe)
// onStep: meldet den Teilschritt (3.7, fürs Protokoll, falls die App hängen bleibt)
export async function processPhoto(src, landmarker, hint = null, onStep = null) {
  const step = (n) => { try { onStep?.(n); } catch {} };
  const isCanvas = typeof HTMLCanvasElement !== 'undefined' && src instanceof HTMLCanvasElement;
  const { img, url, w: W, h: H } = isCanvas ? { img: src, url: null, w: src.width, h: src.height } : await decode(src);
  const blob = isCanvas ? null : src;
  try {
    let lm = null, source = null;
    if (landmarker) {
      // zwei Größen probieren – die Gesichtssuche findet nicht jedes Gesicht in jeder Größe
      for (const side of [1280, 832]) {
        const s = Math.min(1, side / Math.max(W, H));
        step('aufbereitung-verkleinern');
        const sm = canvas(Math.round(W * s), Math.round(H * s));
        sm.getContext('2d').drawImage(img, 0, 0, sm.width, sm.height);
        step('aufbereitung-erkennung');
        try { lm = landmarker.detect(sm)?.faceLandmarks?.[0] || null; } catch (e) { console.warn('Gesichtspunkte', e); }
        release(sm);
        if (lm && lm.length < 468) lm = null;
        if (lm) { source = 'foto'; break; }
      }
    }
    let box = lm;
    if (!lm) {
      const h = fromVideoHint(hint, W, H);
      if (h) { lm = h.lm; box = h.union; source = 'video'; }
    }

    let crop = null, faceW, inner;
    if (lm) {
      let minx = 1, maxx = 0, miny = 1, maxy = 0;
      for (const p of box) {
        if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x;
        if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y;
      }
      const bw = (maxx - minx) * W, bh = (maxy - miny) * H;
      // Rand: seitlich 20 %, oben 30 % (Stirn bis Haaransatz), unten 15 %
      const x0 = Math.max(0, Math.floor(minx * W - 0.2 * bw)), x1 = Math.min(W, Math.ceil(maxx * W + 0.2 * bw));
      const y0 = Math.max(0, Math.floor(miny * H - 0.3 * bh)), y1 = Math.min(H, Math.ceil(maxy * H + 0.15 * bh));
      crop = [x0, y0, x1 - x0, y1 - y0];
      faceW = Math.hypot((lm[454].x - lm[234].x) * W, (lm[454].y - lm[234].y) * H);
      // Messbereich Schärfe: zwischen den Gesichtsrändern, Stirn bis Kinn, Ränder weggelassen
      let ix0 = Math.min(lm[234].x, lm[454].x) * W, ix1 = Math.max(lm[234].x, lm[454].x) * W;
      if (source === 'video') { ix0 = Math.min(ix0, W - ix1); ix1 = W - ix0; } // spiegel-sicher
      const iy0 = lm[10].y * H, iy1 = lm[152].y * H;
      inner = [ix0 + 0.15 * (ix1 - ix0), iy0 + 0.1 * (iy1 - iy0), 0.7 * (ix1 - ix0), 0.8 * (iy1 - iy0)];
    } else {
      faceW = 0.45 * Math.min(W, H);
      inner = [0.3 * W, 0.3 * H, 0.4 * W, 0.4 * H];
    }
    step('aufbereitung-schaerfe');
    const sharp = sharpness(img, inner, faceW);

    let out = blob, outW = W, outH = H;
    if (crop && crop[2] * crop[3] < 0.85 * W * H) {
      step('aufbereitung-zuschnitt');
      const c = canvas(crop[2], crop[3]);
      c.getContext('2d').drawImage(img, crop[0], crop[1], crop[2], crop[3], 0, 0, crop[2], crop[3]);
      step('aufbereitung-jpeg');
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      release(c);
      if (b) { out = b; outW = crop[2]; outH = crop[3]; } else crop = null;
    } else crop = null;
    if (!out) out = await new Promise((r) => img.toBlob(r, 'image/jpeg', 0.92)); // Videobild ohne Zuschnitt

    return { blob: out, width: outW, height: outH, full: [W, H], crop, sharp, face: !!lm, faceFrom: source, faceW: Math.round(faceW), lm: source === 'foto' ? lm : null };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
