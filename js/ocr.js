// Text auf Fotos erkennen (Tesseract.js, läuft auf dem Gerät).
// Für die Inhaltsstoffliste reicht das englische Modell: INCI-Namen sind englisch/lateinisch.

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
const MAX_SIDE = 2800; // kleine Schrift braucht Auflösung, größer wird nur langsamer

let workerP = null;
let progressFn = null;

function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      const { default: Tesseract } = await import('../vendor/tesseract/tesseract.esm.min.js');
      return Tesseract.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
        langPath: BASE + 'lang',
        gzip: true,
        cacheMethod: 'none',     // die App speichert die Dateien selbst (Service Worker)
        workerBlobURL: false,
        logger: (m) => progressFn?.(m),
      });
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

// Foto (File/Blob) → Canvas, richtig gedreht, höchstens MAX_SIDE
export async function fileToCanvas(file, maxSide = MAX_SIDE) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function rotateCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.height; c.height = src.width;
  const g = c.getContext('2d');
  g.translate(c.width, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(src, 0, 0);
  return c;
}

// → { lines: [{ text, conf, box: [x0, y0, x1, y1], h, block, par }], W, H }
export async function recognize(canvas, onStatus) {
  progressFn = (m) => {
    if (!onStatus) return;
    const p = m.progress != null ? ` ${Math.round(m.progress * 100)} %` : '';
    if (/loading tesseract core/.test(m.status)) onStatus(`Texterkennung wird geladen …${p}`);
    else if (/loading language/.test(m.status)) onStatus(`Sprachdaten werden geladen …${p}`);
    else if (/recognizing/.test(m.status)) onStatus(`Text wird gelesen …${p}`);
  };
  const w = await getWorker();
  const { data } = await w.recognize(canvas, {}, { blocks: true });
  progressFn = null;
  const lines = [];
  (data.blocks || []).forEach((b, bi) => {
    (b.paragraphs || []).forEach((p, pi) => {
      (p.lines || []).forEach((l) => {
        const text = (l.text || '').replace(/\s+/g, ' ').trim();
        if (!text) return;
        const bb = l.bbox;
        lines.push({ text, conf: l.confidence, box: [bb.x0, bb.y0, bb.x1, bb.y1], h: bb.y1 - bb.y0, block: bi, par: `${bi}.${pi}` });
      });
    });
  });
  return { lines, W: canvas.width, H: canvas.height };
}

// ---------- Inhaltsstoffliste finden ----------
// Schlüsselwort am Anfang der Liste (I wird oft als l, 1 oder | gelesen)
const KEY = /(?:[il1|]ngr[eéè]d[il1|]ent[se]?|[il1|]nhaltsstoffe|zutaten|bestandteile|[il1|]nc[il1|]|ingredienti|ingredientes|composition|sk[łl]adniki)\s*[:.;]?/i;
const STOP = /(anwendung|gebrauch|hinweis|warnung|achtung|vorsicht|directions|how to use|warning|caution|made in|hergestellt|vertrieb|distributed|www\.|https?:|@|\b\d+\s?ml\b|℮|mindestens haltbar|nach dem öffnen|lot\b|charge|pao)/i;
const START = /\b(aqua|water|eau|aloe barbadensis)\b/i;

const commas = (s) => (s.match(/,/g) || []).length;

// → { start, end, text } (Zeilenindizes, end exklusiv) oder null
export function findIngredients(lines) {
  let start = -1, cut = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].text.match(KEY);
    if (m) { start = i; cut = m.index + m[0].length; break; }
  }
  if (start < 0) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].text.match(START);
      if (m && (commas(lines[i].text) >= 1 || commas(lines[i + 1]?.text || '') >= 2)) { start = i; cut = m.index; break; }
    }
  }
  if (start < 0) return null;
  let end = start + 1;
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].text;
    if (STOP.test(t) && !/,/.test(t.split(STOP)[0])) break;
    const samePar = lines[i].par === lines[start].par || lines[i].par === lines[i - 1].par;
    if (!samePar && commas(t) < 2) break;
    // Höhe stark anders → andere Schrift, meist anderer Abschnitt
    const h0 = lines[start].h || 1;
    if (lines[i].h > h0 * 1.8 || lines[i].h < h0 * 0.45) break;
    end = i + 1;
    if (/\.\s*$/.test(t) && commas(lines[i + 1]?.text || '') < 2) break;
  }
  const sel = new Set();
  for (let i = start; i < end; i++) sel.add(i);
  return { start, end, cut, sel };
}

// ausgewählte Zeilen → Text (Trennstriche am Zeilenende zusammenfügen)
export function joinLines(lines, sel, { cutFirst = 0, firstIndex = -1 } = {}) {
  let out = '';
  [...sel].sort((a, b) => a - b).forEach((i) => {
    let t = lines[i].text;
    if (i === firstIndex && cutFirst) t = t.slice(cutFirst);
    t = t.trim();
    if (!t) return;
    if (!out) { out = t; return; }
    if (/[A-Za-zäöü]-$/.test(out) && /^[a-zäöü]/.test(t)) out = out.slice(0, -1) + t;     // Hydro- genated
    else if (/-$/.test(out)) out += t;                                                      // PEG- 40
    else out += ' ' + t;
  });
  return cleanIngredients(out);
}

export function cleanIngredients(s) {
  return s
    .replace(KEY, '')
    .replace(/\s*[;·•]\s*/g, ', ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.:]+|[\s,.]+$/g, '')
    .trim();
}

// ---------- Produktname finden ----------
// Größte gut gelesene Zeilen (Name und Marke stehen meist groß vorne drauf)
export function nameCandidates(lines, n = 6) {
  return lines
    .filter((l) => l.conf >= 45 && /[A-Za-zÄÖÜäöü]{2,}/.test(l.text) && !/^[\d\s.,%]+$/.test(l.text))
    .map((l) => ({ ...l, text: l.text.replace(/[^\p{L}\p{N}\s&'+.-]/gu, ' ').replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text.length >= 2 && l.text.length <= 40)
    .sort((a, b) => b.h - a.h)
    .slice(0, n);
}
