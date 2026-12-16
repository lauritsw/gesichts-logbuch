// Version 3: Vorschläge der automatischen Erkennung.
// Nach jeder Fotoserie sucht das Modell auf jedem Foto nach Pickeln und Pickelmalen.
// Jeder Fund wird über das Gesichtsnetz des Fotos auf die Gesichtskarte übertragen,
// Funde aus mehreren Winkeln werden zusammengelegt. Gezählt wird erst, was du
// bestätigst – Vorschläge allein ändern keine Auswertung.

import * as db from './db.js';
import { uid, onTrim, captureIdle } from './util.js';
import { UVX as UV, TRIX as TRI, NTX, extendLm } from './meshx.js'; // 3.9.6: mit oberer Stirn
import { loadPhotoCanvas, facingPerTriangle, measureSpot, blobToImageData } from './facemap.js';
import { DETECT_MODEL, detectCanvas, loadDetector, releaseDetector } from './detect.js';
import { ensureMap, zoneAt, pimplesAt, markKind, loadPimples } from './analysis.js';
import { toRefFrame } from './align.js';
import { loadSettings } from './settings.js';

const NT = NTX;
const MIN_FACING = 0.3;   // schräger gesehene Stellen werden auf diesem Foto nicht übernommen
const MERGE = 0.02;       // gleiche Stelle (Kartenanteil, etwa 2 % der Kartenbreite)
const MAX_PER_SESSION = 25;
const PHOTO_SIDE = 1600;  // Foto-Größe fürs Erkennen (das Modell rechnet ohnehin mit 640)

export const SUG_STATUS = { offen: 'offen', bestaetigt: 'bestaetigt', geaendert: 'geaendert', abgelehnt: 'abgelehnt', ueberholt: 'ueberholt' };

// ---------- Foto → Karte ----------
// Punkt (Pixel) auf einem Foto → Kartenkoordinaten u, v (0–1) über das Dreieck des
// Gesichtsnetzes, das an dieser Stelle am direktesten zur Kamera zeigt.
export function photoToMap(lm0, W, H, facing, x, y) {
  const lm = extendLm(lm0);
  let best = null;
  for (let t = 0; t < NT; t++) {
    const f = facing[t];
    if (f < MIN_FACING || (best && f <= best.f)) continue;
    const i0 = TRI[3 * t], i1 = TRI[3 * t + 1], i2 = TRI[3 * t + 2];
    const x0 = lm[3 * i0] * W, y0 = lm[3 * i0 + 1] * H;
    const x1 = lm[3 * i1] * W, y1 = lm[3 * i1 + 1] * H;
    const x2 = lm[3 * i2] * W, y2 = lm[3 * i2 + 1] * H;
    const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(den) < 1e-6) continue;
    const a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / den;
    const b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / den;
    const c = 1 - a - b;
    if (a < -1e-4 || b < -1e-4 || c < -1e-4) continue;
    const u = a * UV[2 * i0] + b * UV[2 * i1] + c * UV[2 * i2];
    const v = 1 - (a * UV[2 * i0 + 1] + b * UV[2 * i1 + 1] + c * UV[2 * i2 + 1]);
    // Maßstab: Kartenanteil je Fotopixel (Wurzel aus dem Flächenverhältnis)
    const aPhoto = Math.abs(den) / 2;
    const aUV = Math.abs((UV[2 * i1] - UV[2 * i0]) * (UV[2 * i2 + 1] - UV[2 * i0 + 1]) - (UV[2 * i2] - UV[2 * i0]) * (UV[2 * i1 + 1] - UV[2 * i0 + 1])) / 2;
    best = { u, v, f, scale: Math.sqrt(aUV / aPhoto) };
  }
  return best;
}

function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i + 1e-9);
}

const near = (a, b, r) => Math.hypot(a.u - b.u, a.v - b.v) < r;

// 3.9.1: Feinsuche in Ausschnitten. Das Modell rechnet mit 640 × 640 – auf dem ganzen Gesichtsfoto sind
// kleine Pickel dann nur wenige Pixel groß. Zusätzlich zum ganzen Foto werden 4 sich überlappende
// Ausschnitte (je 60 % Breite/Höhe) geprüft; dort erscheinen Pickel etwa 1,7-mal so groß.
// Funde am Schnittrand eines Ausschnitts zählen nicht (halb abgeschnitten), gleiche Funde werden
// zusammengelegt (der stärkste zählt).
const TILE_FRAC = 0.6;
export async function detectTiled(can, { tiles = true } = {}) {
  const W = can.width, H = can.height;
  const all = (await detectCanvas(can)).map((d) => ({ ...d, src: 'ganz' }));
  if (tiles) {
    const tw = Math.round(W * TILE_FRAC), th = Math.round(H * TILE_FRAC);
    const t = document.createElement('canvas');
    t.width = tw; t.height = th;
    const g = t.getContext('2d');
    for (const ox of [0, W - tw]) for (const oy of [0, H - th]) {
      await captureIdle();
      g.clearRect(0, 0, tw, th);
      g.drawImage(can, ox, oy, tw, th, 0, 0, tw, th);
      for (const d of await detectCanvas(t)) {
        const [x1, y1, x2, y2] = d.box, m = 4;
        // am inneren Schnittrand abgeschnitten?
        if ((ox > 0 && x1 < m) || (ox + tw < W && x2 > tw - m) || (oy > 0 && y1 < m) || (oy + th < H && y2 > th - m)) continue;
        all.push({ ...d, box: [x1 + ox, y1 + oy, x2 + ox, y2 + oy], src: 'ausschnitt' });
      }
    }
    t.width = 0; t.height = 0;
  }
  // gleiche Klasse an gleicher Stelle: nur den stärksten behalten
  all.sort((a, b) => b.score - a.score);
  const out = [];
  for (const d of all) {
    const cx = (d.box[0] + d.box[2]) / 2, cy = (d.box[1] + d.box[3]) / 2;
    const dup = out.some((k) => k.cls === d.cls && (iou(k.box, d.box) > 0.4
      || (cx > k.box[0] && cx < k.box[2] && cy > k.box[1] && cy < k.box[3])));
    if (!dup) out.push(d);
  }
  return out;
}

// ---------- Erkennung für eine Fotoserie ----------
const running = new Map();
// 3.6: Erkennungsmodell im Hintergrund freigeben, wenn gerade keine Suche läuft
onTrim(() => { if (!running.size) releaseDetector(); });
export const suggestState = { status: {}, message: {} }; // je Sitzung: 'laeuft' | 'fertig' | 'fehler'

export async function detectionEnabled() {
  const s = await loadSettings();
  return s.detect !== false;
}

// Muss für diese Fotoserie (noch) gesucht werden?
export async function needsRun(sid) {
  const settings = await loadSettings();
  if (settings.detect === false) return false;
  const photos = await db.getAllByIndex('photos', 'session', sid);
  if (!photos.length) return false;
  const sig = photos.map((p) => p.id).sort().join(',');
  const prev = ((await db.kvGet('detectRuns', {})) || {})[sid];
  return !(prev && prev.sig === sig && prev.model === DETECT_MODEL.name && prev.marks === (settings.detectMarks !== false));
}

async function saveRun(sid, rec) {
  const runs = (await db.kvGet('detectRuns', {})) || {};
  runs[sid] = rec;
  await db.kvSet('detectRuns', runs);
}

export function ensureSuggestions(sid, { force = false, onStatus = null } = {}) {
  if (running.has(sid)) return running.get(sid);
  const job = (async () => {
    const settings = await loadSettings();
    if (settings.detect === false) return null;
    const photos = await db.getAllByIndex('photos', 'session', sid);
    if (!photos.length) return null;
    const sig = photos.map((p) => p.id).sort().join(',');
    const runs = (await db.kvGet('detectRuns', {})) || {};
    const prev = runs[sid];
    if (!force && prev && prev.sig === sig && prev.model === DETECT_MODEL.name && prev.marks === (settings.detectMarks !== false)) return prev;
    suggestState.status[sid] = 'laeuft';
    const say = (m) => { suggestState.message[sid] = m; onStatus?.(m); };
    say('Pickel werden gesucht …');
    const map = await ensureMap(sid);
    if (!map || map.error) {
      const rec = { sig, model: DETECT_MODEL.name, marks: settings.detectMarks !== false, at: Date.now(), n: 0, skipped: 'keine Karte' };
      await saveRun(sid, rec);
      suggestState.status[sid] = 'fertig';
      return rec;
    }
    if (!photos.some((p) => p.analysis?.lm)) {
      const rec = { sig, model: DETECT_MODEL.name, marks: settings.detectMarks !== false, at: Date.now(), n: 0, skipped: 'kein Gesicht' };
      await saveRun(sid, rec);
      suggestState.status[sid] = 'fertig';
      return rec;
    }
    await loadDetector(say);
    say('Pickel werden gesucht …');
    const { date, slot } = map;
    const wantMarks = settings.detectMarks !== false;

    // 1) Funde je Foto → Karte
    const found = [];
    let ms = 0;
    for (const ph of photos) {
      const lm = ph.analysis?.lm;
      if (!lm) continue;
      await captureIdle();
      const can = await loadPhotoCanvas(ph.blob, PHOTO_SIDE);
      const W = can.width, H = can.height;
      const t0 = performance.now();
      const dets = await detectTiled(can, { tiles: settings.detectTiles !== false });
      ms += performance.now() - t0;
      can.width = 0; can.height = 0;
      const facing = facingPerTriangle(lm, W, H);
      // gleicher Kasten mit beiden Klassen: nur den stärkeren behalten
      dets.sort((a, b) => b.score - a.score);
      const kept = [];
      for (const d of dets) if (!kept.some((k) => iou(k.box, d.box) > 0.6)) kept.push(d);
      for (const d of kept) {
        if (d.cls === 'pickelmal' && !wantMarks) continue;
        if (d.score < DETECT_MODEL.threshold[d.cls]) continue;
        const cx = (d.box[0] + d.box[2]) / 2, cy = (d.box[1] + d.box[3]) / 2;
        const m0 = photoToMap(lm, W, H, facing, cx, cy);
        if (!m0) continue;
        const m = { ...m0, ...toRefFrame(map.align, m0.u, m0.v) }; // Stelle auf der ausgerichteten Karte
        const zone = zoneAt(m.u, m.v);
        if (!zone) continue;
        const r = Math.max(0.006, Math.min(0.03, 0.5 * Math.max(d.box[2] - d.box[0], d.box[3] - d.box[1]) * m.scale));
        found.push({
          cls: d.cls, score: d.score, u: m.u, v: m.v, r, zone, facing: m.f,
          photoId: ph.id, angle: ph.angle, boxN: [d.box[0] / W, d.box[1] / H, d.box[2] / W, d.box[3] / H],
        });
      }
    }

    // 2) Gleiche Stelle aus mehreren Winkeln zusammenlegen (stärkster Fund zählt,
    //    Foto mit dem direktesten Blick wird fürs Prüfen gezeigt)
    found.sort((a, b) => b.score - a.score);
    const merged = [];
    for (const f of found) {
      const m = merged.find((x) => near(x, f, MERGE));
      if (!m) { merged.push({ ...f, views: 1 }); continue; }
      m.views++;
      if (f.facing > m.facing + 0.1) Object.assign(m, { photoId: f.photoId, angle: f.angle, boxN: f.boxN, facing: f.facing });
    }

    // 3) Schon Bekanntes weglassen
    const [pimples, allSug] = await Promise.all([loadPimples(), db.getAll('suggestions')]);
    const { active, marks } = pimplesAt(pimples, date, slot);
    const known = [...active, ...marks];
    const rejected = allSug.filter((s) => s.status === 'abgelehnt' && s.sessionId !== sid && dayDiff(s.date, date) >= 0 && dayDiff(s.date, date) <= 3);
    const mine = allSug.filter((s) => s.sessionId === sid);
    const decidedHere = mine.filter((s) => s.status !== 'offen' && s.status !== 'ueberholt');
    const olderOpen = allSug.filter((s) => s.status === 'offen' && s.sessionId !== sid && s.date <= date);

    let mapImg = null;
    const fresh = [];
    for (const m of merged) {
      if (known.some((p) => near(p, m, MERGE))) continue;
      if (decidedHere.some((s) => near(s, m, MERGE))) continue;
      if (rejected.some((s) => near(s, m, MERGE * 0.75))) continue;
      fresh.push(m);
      if (fresh.length >= MAX_PER_SESSION) break;
    }

    // 4) Speichern: alte offene Vorschläge dieser Sitzung ersetzen, ältere an derselben Stelle als überholt markieren
    const now = Date.now();
    const writes = [];
    for (const s of mine) if (s.status === 'offen') await db.del('suggestions', s.id);
    for (const s of olderOpen) {
      if (fresh.some((m) => near(s, m, MERGE))) writes.push({ ...s, status: 'ueberholt', decidedAt: now });
    }
    for (const m of fresh) {
      let color = null;
      if (m.cls === 'pickelmal') {
        try {
          mapImg = mapImg || await blobToImageData(map.blob);
          const k = markKind(measureSpot(mapImg, m.u, m.v, Math.max(0.008, m.r)));
          color = k === 'braun' ? 'braun' : 'rot';
        } catch { color = 'rot'; }
      }
      writes.push({
        id: uid(), sessionId: sid, date, slot, model: DETECT_MODEL.name, cls: m.cls, score: Math.round(m.score * 1000) / 1000,
        u: round4(m.u), v: round4(m.v), r: round4(m.r), zone: m.zone, color, views: m.views, frame: map.frame || null,
        photoId: m.photoId, angle: m.angle, boxN: m.boxN.map(round4), status: 'offen', createdAt: now,
      });
    }
    if (writes.length) await db.putMany('suggestions', writes);
    const rec = { sig, model: DETECT_MODEL.name, marks: wantMarks, at: now, n: fresh.length, ms: Math.round(ms) };
    await saveRun(sid, rec);
    suggestState.status[sid] = 'fertig';
    return rec;
  })().catch((e) => { suggestState.status[sid] = 'fehler'; suggestState.message[sid] = e.message || String(e); throw e; })
    .finally(() => running.delete(sid));
  running.set(sid, job);
  return job;
}

export function isRunning(sid) { return running.has(sid); }

// Fotos gelöscht: Vorschläge zu diesen Fotos und ggf. den Lauf der Sitzung entfernen
export async function forgetPhoto(photoId, sid) {
  const list = await db.getAllByIndex('suggestions', 'session', sid);
  const left = await db.getAllByIndex('photos', 'session', sid);
  for (const s of list) if (s.photoId === photoId || !left.length) await db.del('suggestions', s.id);
  const runs = (await db.kvGet('detectRuns', {})) || {};
  if (runs[sid]) { delete runs[sid]; await db.kvSet('detectRuns', runs); }
}

export async function openSuggestions(sid) {
  const list = await db.getAllByIndex('suggestions', 'session', sid);
  return list.filter((s) => s.status === 'offen').sort((a, b) => b.score - a.score);
}

// ---------- Entscheiden ----------
// choice: 'pickel' | 'rot' | 'braun' | 'nichts'
// sameAs (3.9.4): Pickel, der doch nicht abgeheilt war – kein neuer Eintrag, der Vorschlag zeigt auf ihn
export async function decide(sug, choice, { sameAs = null } = {}) {
  const now = Date.now();
  if (sameAs && choice === 'pickel') {
    await db.put('suggestions', { ...sug, status: sug.cls === 'pickel' ? 'bestaetigt' : 'geaendert', result: choice, pimpleId: sameAs.id, decidedAt: now });
    return sameAs;
  }
  if (choice === 'nichts') {
    await db.put('suggestions', { ...sug, status: 'abgelehnt', result: 'nichts', decidedAt: now });
    return null;
  }
  const base = {
    id: uid(), u: sug.u, v: sug.v, zone: sug.zone, firstDate: sug.date, firstSlot: sug.slot, frame: sug.frame || null,
    fadedDate: null, marks: {}, createdAt: now, source: 'erkennung', suggestionId: sug.id,
  };
  const rec = choice === 'pickel'
    ? { ...base, kind: 'pickel', type: null, healedDate: null, markType: null }
    : { ...base, kind: 'mal', type: 'Pickelmal', markColor: choice, markType: choice, healedDate: sug.date };
  const same = (choice === 'pickel') === (sug.cls === 'pickel');
  await db.put('pimples', rec);
  await db.put('suggestions', { ...sug, status: same ? 'bestaetigt' : 'geaendert', result: choice, pimpleId: rec.id, decidedAt: now });
  return rec;
}

// ---------- Ausschnitt fürs Prüfen ----------
// Bildausschnitt um den Fund (aus dem Originalfoto) mit Kreis → Canvas
export async function suggestionCrop(sug, size = 320) {
  const ph = sug.photoId ? await db.get('photos', sug.photoId) : null;
  if (!ph?.blob) return null;
  const url = URL.createObjectURL(ph.blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const [x1, y1, x2, y2] = sug.boxN;
    const cx = (x1 + x2) / 2 * W, cy = (y1 + y2) / 2 * H;
    const bw = Math.max((x2 - x1) * W, (y2 - y1) * H);
    const side = Math.min(Math.max(W, H), Math.max(bw * 5, 0.16 * W));
    const sx = Math.max(0, Math.min(W - side, cx - side / 2)), sy = Math.max(0, Math.min(H - side, cy - side / 2));
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, size, size);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    const k = size / side;
    const r = Math.max(10, bw * k * 0.75);
    const px = (cx - sx) * k, py = (cy - sy) * k;
    g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.75)';
    g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2; g.strokeStyle = '#fff'; g.setLineDash([6, 4]);
    g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.stroke();
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function confidenceText(score) {
  return score >= 0.6 ? 'ziemlich sicher' : score >= 0.4 ? 'eher sicher' : 'unsicher';
}

// Wie oft lag die Erkennung richtig? (für die Auswertung)
export async function suggestionStats() {
  const [all0, sids] = await Promise.all([db.getAll('suggestions'), db.photoSessionIds()]);
  const all = all0.filter((s) => sids.has(s.sessionId)); // Fotos gelöscht → zählt nicht mehr
  const out = { pickel: { ja: 0, anders: 0, nein: 0 }, pickelmal: { ja: 0, anders: 0, nein: 0 }, offen: 0 };
  for (const s of all) {
    if (s.status === 'offen') { out.offen++; continue; }
    const o = out[s.cls];
    if (!o) continue;
    if (s.status === 'bestaetigt') o.ja++;
    else if (s.status === 'geaendert') o.anders++;
    else if (s.status === 'abgelehnt') o.nein++;
  }
  return out;
}

function round4(x) { return Math.round(x * 10000) / 10000; }
function dayDiff(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}
