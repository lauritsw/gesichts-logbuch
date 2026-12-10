// Auswertung für Version 2: Karten berechnen, Grundton, gereizte Haut,
// größere gerötete Flächen, Pickel und Pickelmale, Verläufe mit
// „Tendenz“ (früh, breiter Bereich) und „belastbar“ (ab 4 Wochen).

import * as db from './db.js';
import * as diag from './diag.js';
import { loadImageLandmarker } from './capture.js';
import {
  MAP_VERSION, GRID, MAP_SIZE, ZONE_LABELS, PHOTO_MAX, loadPhotoCanvas, detectLandmarks, composeMap, measureMap,
  measureSpot, blobToImageData, imageDataToBlob, zoneMask, PIMPLE_TYPES,
} from './facemap.js';
import { ZONE_KEYS } from './facemesh-data.js';
import { chromophoreVectors, chromophores, median, mad, mean, pctChange, meanCI } from './color.js';
import { todayStr, onTrim, captureIdle } from './util.js';
import { firstUse } from './knowledge.js';
import { alignToRef, warpMap, toRefFrame } from './align.js';
import { activeGroup } from './inci.js';


function dayDiff(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}
function addDaysStr(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
const slotOrder = (s) => (s === 'morgen' ? 0 : 1);
const byTime = (a, b) => a.date.localeCompare(b.date) || slotOrder(a.slot) - slotOrder(b.slot);

// ---------------------------------------------------------------------------
// Karten berechnen
// ---------------------------------------------------------------------------
// 3.4.2: immer nur eine Karte auf einmal (jede braucht viel Speicher); klappt es in voller
// Größe nicht, zweiter Versuch mit verkleinerten Fotos. Fehler mit Grund ins Protokoll.
const running = new Map();
let mapQueue = Promise.resolve();
export function ensureMap(sid, opts = {}) {
  if (running.has(sid)) return running.get(sid);
  const job = mapQueue.then(() => buildMap(sid, opts));
  mapQueue = job.catch(() => {});
  running.set(sid, job);
  job.then(() => running.delete(sid), () => running.delete(sid));
  return job;
}
function stageError(stage, e) {
  const err = new Error(`${stage}: ${diag.errText(e)}`);
  err.stage = stage;
  return err;
}
// Fotos einer Sitzung → zusammengesetzte (noch nicht ausgerichtete) Karte
async function composeSession(sid, photos, force) {
  let landmarker = null;
  const items = [], lost = [];
  for (const ph of photos) {
    await captureIdle();
    let lm = ph.analysis?.lm;
    // 3.4.3: Fotos ohne Gesichtspunkte nicht für immer ausschließen – bei „Erneut berechnen“
    // und nach diesem Update noch einmal suchen (früher blieb ein Fehlschlag gespeichert)
    if (!ph.analysis || (!lm && (force || (ph.analysis.v || 1) < 2))) {
      try { landmarker = landmarker || await loadImageLandmarker(); } catch (e) { throw stageError('Gesichtserkennung laden', e); }
      const can = await loadPhotoCanvas(ph.blob);
      try { lm = await detectLandmarks(can, landmarker); } catch (e) { throw stageError('Gesichtspunkte finden', e); } finally { can.width = can.height = 0; }
      let src = 'foto';
      if (!lm && ph.lmCapture) { lm = ph.lmCapture; src = 'aufnahme'; } // Punkte von der Aufnahme
      ph.analysis = { lm, found: !!lm, at: Date.now(), v: 2, src };
      await db.put('photos', ph);
      if (src === 'aufnahme') diag.log('karte', `${sid}: ${ph.angle} – Gesichtspunkte aus der Aufnahme übernommen`);
    }
    if (!lm) lost.push(ph.angle);
    // Fotos werden erst beim Zusammensetzen einzeln in voller Größe geladen
    if (lm) items.push({ id: ph.id, angle: ph.angle, lm, aspect: ph.width && ph.height ? ph.width / ph.height : 0, blob: ph.blob });
  }
  if (!items.length) return { items, lost, comp: null };
  let comp, lite = false;
  try {
    comp = await composeMap(items.map((i) => ({ ...i, load: () => loadPhotoCanvas(i.blob, PHOTO_MAX) })));
  } catch (e) {
    // meist zu wenig Speicher: noch einmal mit Fotos auf 2048 Pixel verkleinert
    diag.log('karte', `${sid}: volle Größe fehlgeschlagen (${diag.errText(e)}) – zweiter Versuch verkleinert`);
    lite = true;
    try {
      comp = await composeMap(items.map((i) => ({ ...i, load: () => loadPhotoCanvas(i.blob, 2048) })));
    } catch (e2) { throw stageError('Zusammensetzen', e2); }
  }
  return { items, lost, comp, lite };
}

// ---------- Bezugskarte (3.5.0) ----------
// Alle Karten werden an einer festen Bezugskarte ausgerichtet, damit dieselbe Hautstelle an jedem
// Tag an derselben Stelle liegt. Gewählt wird einmal die Fotoserie mit dem schärfsten Frontfoto
// (vollständige Serien zuerst); das Bild bleibt gespeichert (kv mapRefImg, nicht im Backup –
// nach einer Wiederherstellung wird es aus derselben Serie neu gebildet).
let refImgCache = null;
async function refImageData(ref) {
  if (refImgCache?.at === ref.at) return refImgCache.img;
  const img = await blobToImageData(ref.blob);
  refImgCache = { at: ref.at, img };
  return img;
}
export async function currentRef() { return db.kvGet('mapRef'); }
async function getRef(sid, sig, own) {
  const ref = await db.kvGet('mapRef');
  const sids = await db.photoSessionIds();
  if (ref) {
    const blob = await db.kvGet('mapRefImg');
    if (blob) return { ...ref, blob };
    if (ref.sid === sid) {
      const b = await imageDataToBlob(own.imageData);
      await db.kvSet('mapRefImg', b);
      return { ...ref, blob: b };
    }
    if (sids.has(ref.sid)) {
      const photos = await db.getAllByIndex('photos', 'session', ref.sid);
      const cs = await composeSession(ref.sid, photos, false);
      if (cs.comp) {
        const b = await imageDataToBlob(cs.comp.imageData);
        await db.kvSet('mapRefImg', b);
        diag.log('karte', `Bezugskarte ${ref.sid} neu gebildet`);
        return { ...ref, blob: b };
      }
    }
    diag.log('karte', `Bezugskarte ${ref.sid} nicht mehr vorhanden – neue wird gewählt`);
  }
  // neue Bezugskarte wählen
  const photos = await db.getAll('photos');
  const by = new Map();
  for (const p of photos) { if (!by.has(p.sessionId)) by.set(p.sessionId, []); by.get(p.sessionId).push(p); }
  let best = sid, bestScore = -1;
  for (const [s, list] of by) {
    const front = list.find((p) => p.angle === 'vorne');
    if (!front) continue;
    const score = (list.length >= 3 ? 1000 : 0) + (front.meta?.sharpness || 0);
    if (score > bestScore) { bestScore = score; best = s; }
  }
  let img = null, refSig = sig;
  if (best === sid) img = own.imageData;
  else {
    const list = by.get(best).sort((a, b) => (a.id < b.id ? -1 : 1));
    const cs = await composeSession(best, list, false);
    if (cs.comp) { img = cs.comp.imageData; refSig = list.map((p) => p.id).sort().join(','); }
    else { img = own.imageData; best = sid; }
  }
  const blob = await imageDataToBlob(img);
  const rec = { sid: best, sig: refSig, at: Date.now() };
  await db.kvSet('mapRefImg', blob);
  await db.kvSet('mapRef', rec);
  diag.log('karte', `Bezugskarte gewählt: ${best}`);
  return { ...rec, blob };
}

async function buildMap(sid, { force = false } = {}) {
  {
    const photos = await db.getAllByIndex('photos', 'session', sid);
    const old = await db.get('maps', sid);
    if (!photos.length) { if (old) await db.del('maps', sid); return null; }
    const sig = photos.map((p) => p.id).sort().join(',');
    if (!force && old && old.version === MAP_VERSION && old.sig === sig) return old;
    const [date, slot] = [photos[0].date, photos[0].slot];
    const t0 = performance.now();
    const { items, lost, comp, lite } = await composeSession(sid, photos, force);
    if (!comp) {
      diag.log('karte', `${sid}: auf keinem Foto ein Gesicht erkannt`);
      const rec = { sessionId: sid, date, slot, version: MAP_VERSION, sig, error: 'Auf den Fotos wurde kein Gesicht erkannt.', createdAt: Date.now() };
      await db.put('maps', rec);
      return rec;
    }
    // an der Bezugskarte ausrichten
    let frame = null, align = null, alignInfo = null;
    try {
      await captureIdle();
      const ref = await getRef(sid, sig, comp);
      frame = ref.at;
      if (!(ref.sid === sid && ref.sig === sig)) {
        const mask = zoneMask();
        const r = await alignToRef(comp.imageData, await refImageData(ref), mask);
        alignInfo = { blocks: r.blocks, before: Math.round(r.before * 1000) / 1000, after: Math.round(r.after * 1000) / 1000, px: Math.round(r.mean * MAP_SIZE), used: r.used, ms: r.ms };
        if (r.used) { comp.imageData = await warpMap(comp.imageData, r.field, mask); align = r.field; }
      }
    } catch (e) { diag.log('karte', `${sid}: Ausrichten fehlgeschlagen – ${diag.errText(e)}`); }
    await captureIdle();
    const nMaps = await db.count('maps');
    let meas, blob;
    try {
      meas = await measureMap(comp.imageData, { wantSamples: nMaps < 12 });
      blob = await imageDataToBlob(comp.imageData);
      if (!blob) throw new Error('Kartenbild ließ sich nicht speichern');
    } catch (e) { throw stageError('Auswerten', e); }
    const share = Object.entries(comp.share || {}).map(([a, v]) => `${a} ${v} %`).join(', ');
    const al = alignInfo ? (alignInfo.used ? `, ausgerichtet (im Mittel ${alignInfo.px} px verschoben, Übereinstimmung ${alignInfo.before} → ${alignInfo.after})` : `, nicht ausgerichtet (${alignInfo.blocks} Stellen, ${alignInfo.before} → ${alignInfo.after})`) : ', Bezugskarte';
    diag.log('karte', `${sid}: berechnet aus ${share}${lost.length ? ` – ohne ${lost.join(', ')} (kein Gesicht erkannt)` : ''}${al}${lite ? ', verkleinert' : ''}, ${Math.round(performance.now() - t0)} ms`);
    const rec = {
      sessionId: sid, date, slot, version: MAP_VERSION, sig, blob, share: comp.share, lostAngles: lost, frame, align, alignInfo,
      exposure: comp.exposure, gains: comp.gains, coverage: Math.round(comp.coverage * 1000) / 1000,
      zones: meas.zones, grid: meas.grid, samples: meas.samples,
      angles: items.map((i) => i.angle), missing: photos.length - items.length, lite, ms: Math.round(performance.now() - t0), createdAt: Date.now(),
    };
    try { await db.put('maps', rec); } catch (e) { throw stageError('Speichern', e); }
    imageCache.set(sid, comp.imageData);
    if (imageCache.size > 4) imageCache.delete(imageCache.keys().next().value);
    return rec;
  }
}

const imageCache = new Map();
// 3.6: im Hintergrund Speicher freigeben (nur wenn keine Karte berechnet wird und keine Aufnahme offen ist).
// Die Gesichtserkennung selbst bleibt seit 3.7 erhalten (wie bis 3.5).
onTrim(() => {
  if (running.size || document.querySelector('.cam')) return;
  imageCache.clear();
  refImgCache = null;
});
async function mapImage(map) {
  if (imageCache.has(map.sessionId)) return imageCache.get(map.sessionId);
  const img = await blobToImageData(map.blob);
  imageCache.set(map.sessionId, img);
  if (imageCache.size > 4) imageCache.delete(imageCache.keys().next().value); // je Karte 16 MB
  return img;
}

// Es zählt nur, was zu noch vorhandenen Fotos gehört: Sind die Fotos einer Sitzung gelöscht,
// fallen ihre Karte, die dort zuerst markierten Pickel/Male und ihre Messungen aus allem heraus.
export async function allMaps() {
  const [maps, sids] = await Promise.all([db.getAll('maps'), db.photoSessionIds()]);
  for (const m of maps) if (!sids.has(m.sessionId)) db.del('maps', m.sessionId).catch(() => {}); // Fotos gelöscht → Karte weg
  return maps.filter((m) => m.blob && m.version === MAP_VERSION && sids.has(m.sessionId)).sort(byTime);
}

export function firstSessionHasPhotos(sids, p) {
  if (!p.firstDate) return true;
  if (p.firstSlot) return sids.has(`${p.firstDate}_${p.firstSlot}`);
  return sids.has(`${p.firstDate}_morgen`) || sids.has(`${p.firstDate}_abend`);
}

export async function loadPimples() {
  const [all, sids] = await Promise.all([db.getAll('pimples'), db.photoSessionIds()]);
  await migrateFrames(all);
  return all.filter((p) => firstSessionHasPhotos(sids, p));
}

// 3.5.0: Markierungen und Vorschläge, die auf einer noch nicht ausgerichteten Karte gesetzt wurden,
// einmal auf die Bezugskarte umrechnen – sobald die Karte ihres Tages ausgerichtet vorliegt.
let migrating = null;
async function migrateFrames(pimples) {
  while (migrating) await migrating; // nicht doppelt gleichzeitig
  migrating = migrateNow(pimples).finally(() => { migrating = null; });
  return migrating;
}
async function migrateNow(pimples) {
  const ref = await db.kvGet('mapRef');
  if (!ref) return;
  const fresh = new Map((await db.getAll('pimples')).map((p) => [p.id, p]));
  const todoP = pimples.filter((p) => !p.frame && !fresh.get(p.id)?.frame);
  const sugs = (await db.getAll('suggestions')).filter((s) => !s.frame && s.status === 'offen');
  if (!todoP.length && !sugs.length) return;
  const maps = new Map((await db.getAll('maps')).filter((m) => m.blob && m.version === MAP_VERSION && m.frame === ref.at).map((m) => [m.sessionId, m]));
  let n = 0;
  for (const p of todoP) {
    const m = maps.get(`${p.firstDate}_${p.firstSlot}`) || maps.get(`${p.firstDate}_morgen`) || maps.get(`${p.firstDate}_abend`);
    if (!m) continue;
    const q = toRefFrame(m.align, p.u, p.v);
    p.u = Math.round(q.u * 1e4) / 1e4; p.v = Math.round(q.v * 1e4) / 1e4; p.frame = ref.at;
    p.marks = {}; // Messungen an der neuen Stelle wiederholen
    await db.put('pimples', p);
    n++;
  }
  for (const s of sugs) {
    const m = maps.get(s.sessionId);
    if (!m) continue;
    const q = toRefFrame(m.align, s.u, s.v);
    await db.put('suggestions', { ...s, u: Math.round(q.u * 1e4) / 1e4, v: Math.round(q.v * 1e4) / 1e4, frame: ref.at });
  }
  if (n) diag.log('karte', `${n} Markierung${n > 1 ? 'en' : ''} auf die Bezugskarte umgerechnet`);
}

// ---------------------------------------------------------------------------
// Farbrichtungen (Hämoglobin/Melanin) aus den ersten Karten lernen
// ---------------------------------------------------------------------------
export async function chromoVectors(maps) {
  const saved = await db.kvGet('chromo');
  if (saved?.frozen) return saved;
  const withSamples = maps.filter((m) => m.samples?.length).slice(0, 12);
  if (!withSamples.length) return saved || null;
  if (saved && saved.nMaps === withSamples.length) return saved;
  const total = withSamples.reduce((n, m) => n + m.samples.length, 0);
  const all = new Float32Array(total);
  let o = 0;
  for (const m of withSamples) { all.set(m.samples, o); o += m.samples.length; }
  const v = chromophoreVectors(all);
  const rec = v ? { ...v, nMaps: withSamples.length, frozen: withSamples.length >= 6, at: Date.now() } : { failed: true, nMaps: withSamples.length };
  await db.kvSet('chromo', rec);
  return rec;
}

function zoneValue(map, zone, metric, vec) {
  const z = map.zones?.[zone];
  if (!z) return null;
  if (metric === 'a') return z.a;
  if (!vec?.hem) return null;
  const c = chromophores(z.p1, z.p2, vec);
  return c ? c[metric] : null;
}

// Welcher Rechenweg ist an unveränderter Haut ruhiger? (ab 10 Morgenkarten)
export function chooseMetric(mornings, vec) {
  if (mornings.length < 10 || !vec?.hem) return 'a';
  const score = (metric) => {
    const s = [];
    for (const zone of ZONE_KEYS) {
      const v = mornings.map((m) => zoneValue(m, zone, metric, vec)).filter((x) => x != null);
      if (v.length < 6) continue;
      const diffs = v.slice(1).map((x, i) => Math.abs(x - v[i]));
      s.push(median(diffs) / Math.max(1e-6, Math.abs(median(v))));
    }
    return s.length ? median(s) : Infinity;
  };
  return score('hem') < score('a') ? 'hem' : 'a';
}
export const METRIC_LABEL = { a: 'Rot-Wert a*', hem: 'Blutfarbstoff-Anteil' };

// ---------------------------------------------------------------------------
// Grundton und gereizte Haut
// ---------------------------------------------------------------------------
function baselineMaps(maps, map, n = 14) {
  return maps.filter((m) => m.slot === map.slot && byTime(m, map) < 0).slice(-n);
}

// Zellen des Rasters je Zone (Zellmitte in der Zonenmaske)
let cellZoneCache = null;
function cellZones() {
  if (cellZoneCache) return cellZoneCache;
  const mask = zoneMask(), G = GRID, cell = MAP_SIZE / G;
  cellZoneCache = new Int8Array(G * G);
  for (let i = 0; i < G * G; i++) {
    const px = Math.floor(((i % G) + 0.5) * cell), py = Math.floor((Math.floor(i / G) + 0.5) * cell);
    cellZoneCache[i] = Math.max(-1, mask[py * MAP_SIZE + px]);
  }
  return cellZoneCache;
}

// Abweichung je Rasterzelle vom Grundton (Median der letzten Karten zur selben Tageszeit)
export function rednessDelta(maps, map) {
  const base = baselineMaps(maps, map);
  if (base.length < 4) return null;
  const G = GRID, delta = new Float32Array(G * G).fill(NaN), spread = new Float32Array(G * G).fill(NaN), level = new Float32Array(G * G).fill(NaN);
  for (let i = 0; i < G * G; i++) {
    const now = map.grid?.a?.[i];
    if (!Number.isFinite(now)) continue;
    const vals = base.map((m) => m.grid?.a?.[i]).filter(Number.isFinite);
    if (vals.length < 3) continue;
    const md = median(vals);
    delta[i] = now - md;
    spread[i] = Math.max(0.5, mad(vals));
    level[i] = md;
  }
  delta.spread = spread;
  delta.level = level;
  return delta;
}

// Zonen, die deutlich röter sind als üblich: ganze Zone (Median) oder ein Teil davon (Zellen)
export function irritationForMap(maps, map) {
  const base = baselineMaps(maps, map);
  if (base.length < 4) return { ready: false, have: base.length, need: 4 };
  const delta = rednessDelta(maps, map);
  const cz = cellZones();
  const zones = [];
  ZONE_KEYS.forEach((zone, zi) => {
    let n = 0, hot = 0, sumD = 0, sumL = 0;
    for (let i = 0; i < delta.length; i++) {
      if (cz[i] !== zi || !Number.isFinite(delta[i])) continue;
      n++;
      if (delta[i] > 1.5 && delta[i] > 2.5 * delta.spread[i]) { hot++; sumD += delta[i]; sumL += delta.level[i]; }
    }
    const now = map.zones?.[zone]?.a;
    const vals = base.map((m) => m.zones?.[zone]?.a).filter((x) => x != null);
    let whole = null;
    if (now != null && vals.length >= 4) {
      const m = median(vals), sp = Math.max(0.4, mad(vals)), d = now - m;
      if (d > Math.max(1.0, 2.5 * sp)) whole = { delta: d, pct: d / Math.abs(m) * 100 };
    }
    const share = n ? hot / n : 0;
    if (whole) zones.push({ zone, share: 1, delta: Math.round(whole.delta * 10) / 10, pct: Math.round(whole.pct) });
    else if (n >= 8 && share >= 0.1) zones.push({ zone, share: Math.round(share * 100) / 100, delta: Math.round(sumD / hot * 10) / 10, pct: Math.round(sumD / Math.max(1e-6, sumL) * 100) });
  });
  return { ready: true, zones };
}

// Größere gerötete Flächen: zusammenhängende Rasterzellen deutlich über dem Grundton
export function rednessAreas(delta, minCells = 12, thr = 2.5) {
  if (!delta) return [];
  const G = GRID, seen = new Uint8Array(G * G), areas = [];
  const mask = zoneMask(), cell = MAP_SIZE / G;
  for (let i = 0; i < G * G; i++) {
    if (seen[i] || !(delta[i] > thr)) continue;
    const stack = [i], cells = [];
    seen[i] = 1;
    while (stack.length) {
      const c = stack.pop();
      cells.push(c);
      const x = c % G, y = Math.floor(c / G);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue;
        const n = ny * G + nx;
        if (!seen[n] && delta[n] > thr) { seen[n] = 1; stack.push(n); }
      }
    }
    if (cells.length < minCells) continue;
    const zc = {};
    for (const c of cells) {
      const px = Math.floor(((c % G) + 0.5) * cell), py = Math.floor((Math.floor(c / G) + 0.5) * cell);
      const z = mask[py * MAP_SIZE + px];
      if (z >= 0) zc[ZONE_KEYS[z]] = (zc[ZONE_KEYS[z]] || 0) + 1;
    }
    const zone = Object.entries(zc).sort((a, b) => b[1] - a[1])[0]?.[0];
    areas.push({ cells, zone, size: cells.length, mean: Math.round(mean(cells.map((c) => delta[c])) * 10) / 10 });
  }
  return areas;
}

// Mögliche Auslöser kurz vor einer Karte: Rasur und (neue) Produkte
export function causesBefore(map, { days, sessions, productsById, firstUseMap }) {
  const out = [];
  const dayRec = days.find((d) => d.date === map.date);
  const prevDay = days.find((d) => d.date === addDaysStr(map.date, -1));
  if (dayRec?.rasur === true || (map.slot === 'morgen' && prevDay?.rasur === true)) out.push('Rasur');
  const prior = sessions.filter((s) => {
    const dd = dayDiff(s.date, map.date);
    if (map.slot === 'morgen') return dd === 1;
    return (dd === 0 && s.slot === 'morgen') || (dd === 1 && s.slot === 'abend');
  });
  const seen = new Set();
  for (const s of prior) {
    for (const e of s.products || []) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const p = productsById.get(e.id);
      if (!p) continue;
      const first = firstUseMap.get(e.id);
      const isNew = first && dayDiff(first, map.date) <= 5;
      const groups = [...strongIn(p).keys()].map((g) => STRONG_SHORT[g]);
      const extra = [...groups, ...(isNew ? ['neu'] : [])];
      out.push({ text: extra.length ? `${p.name} (${extra.join(', ')})` : p.name, strong: groups.length > 0 });
    }
  }
  // Reizquellen (Rasur, starke Wirkstoffe) zuerst
  return out.map((x) => (typeof x === 'string' ? { text: x, strong: true } : x))
    .sort((a, b) => Number(b.strong) - Number(a.strong)).map((x) => x.text);
}

// ---------------------------------------------------------------------------
// Pickel und Pickelmale
// ---------------------------------------------------------------------------
export function zoneAt(u, v) {
  const mask = zoneMask();
  const x = Math.min(MAP_SIZE - 1, Math.max(0, Math.round(u * MAP_SIZE)));
  const y = Math.min(MAP_SIZE - 1, Math.max(0, Math.round(v * MAP_SIZE)));
  const z = mask[y * MAP_SIZE + x];
  return z >= 0 ? ZONE_KEYS[z] : null;
}

// Einträge mit kind === 'mal' sind selbst markierte Pickelmale (healedDate = Tag des Markierens).
// Sie zählen nicht als Pickel.
export const isPimple = (p) => !p.deleted && p.kind !== 'mal';

// Pickel, die zu einem Zeitpunkt aktiv sind bzw. ein sichtbares Mal hinterlassen
export function pimplesAt(pimples, date) {
  const active = [], marks = [];
  for (const p of pimples) {
    if (p.deleted || p.firstDate > date) continue;
    if (!p.healedDate || p.healedDate > date) active.push(p);
    else if (p.markType !== 'kein Mal' && (!p.fadedDate || p.fadedDate > date)) marks.push(p); // noch nicht gemessen zählt als Mal
  }
  return { active, marks };
}

const RED = 1.5, BROWN = -2.0;
export function markKind(m) {
  if (!m) return null;
  const red = m.da >= RED, brown = m.dL <= BROWN;
  return red && brown ? 'rot-braun' : red ? 'rot' : brown ? 'braun' : 'kein Mal';
}

// Pickelmale nachmessen (Morgenkarten bevorzugt, weil die Haut dann am ruhigsten ist)
export async function updateMarks(pimples, maps) {
  const changed = [];
  const have = new Set(maps.map((m) => m.sessionId));
  for (const p of pimples) {
    // Messungen von Karten, deren Fotos gelöscht sind, zählen nicht mehr
    if (p.marks && Object.keys(p.marks).some((k) => !have.has(k))) {
      for (const k of Object.keys(p.marks)) if (!have.has(k)) delete p.marks[k];
      await db.put('pimples', p);
      changed.push(p.id);
    }
    if (p.deleted || !p.healedDate || p.fadedDate) continue;
    let after = maps.filter((m) => m.date >= p.healedDate && m.slot === 'morgen');
    if (!after.length) after = maps.filter((m) => m.date >= p.healedDate);
    p.marks = p.marks || {};
    let dirty = false;
    for (const m of after) {
      if (p.marks[m.sessionId] !== undefined) continue;
      const img = await mapImage(m);
      const r = measureSpot(img, p.u, p.v);
      p.marks[m.sessionId] = r ? { date: m.date, ...r } : null;
      dirty = true;
    }
    const series = Object.values(p.marks).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
    if (p.kind === 'mal') {
      // selbst markiert: Farbe bleibt wie gewählt; verblasst erst, wenn es einmal messbar war
      // und danach zweimal hintereinander nicht mehr
      if (p.markType !== p.markColor) { p.markType = p.markColor || 'rot'; dirty = true; }
      const first = series.findIndex((x) => markKind(x) !== 'kein Mal');
      if (first >= 0) {
        for (let i = first + 1; i < series.length - 1; i++) {
          if (markKind(series[i]) === 'kein Mal' && markKind(series[i + 1]) === 'kein Mal') {
            if (p.fadedDate !== series[i].date) { p.fadedDate = series[i].date; dirty = true; }
            break;
          }
        }
      }
    } else if (series.length) {
      const kind = markKind(series[0]);
      if (p.markType !== kind) { p.markType = kind; dirty = true; }
      if (kind === 'kein Mal') {
        if (p.fadedDate !== p.healedDate) { p.fadedDate = p.healedDate; dirty = true; }
      } else {
        for (let i = 1; i < series.length - 1; i++) {
          if (markKind(series[i]) === 'kein Mal' && markKind(series[i + 1]) === 'kein Mal') {
            p.fadedDate = series[i].date;
            dirty = true;
            break;
          }
        }
      }
    }
    if (dirty) { await db.put('pimples', p); changed.push(p.id); }
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Pickel nach starken Wirkstoffen
// Starke Wirkstoffe können die Hautbarriere belasten; laut AAD kann jede Reizung
// der Haut mehr Pickel bringen. Retinoide und Säuren können außerdem in den
// ersten Wochen eine Anfangsverschlechterung („Purging“) auslösen.
// Gezählt werden die an einem Tag neu markierten Pickel, verglichen mit Tagen
// ohne starken Wirkstoff in den 48 Stunden davor.
// ---------------------------------------------------------------------------
export const STRONG_LABEL = {
  'Retinoid': 'Retinoid',
  'Säure (BHA)': 'Salicylsäure (BHA)',
  'Fruchtsäure (AHA)': 'Fruchtsäure (AHA)',
  'Benzoylperoxid': 'Benzoylperoxid',
};
const STRONG_SHORT = { 'Retinoid': 'Retinoid', 'Säure (BHA)': 'Salicylsäure', 'Fruchtsäure (AHA)': 'Fruchtsäure', 'Benzoylperoxid': 'Benzoylperoxid' };
// Reizquellen: starke Wirkstoffe und Rasur
export const IRRITANT_LABEL = { ...STRONG_LABEL, Rasur: 'Rasur' };
const PURGE_GROUPS = new Set(['Retinoid', 'Säure (BHA)', 'Fruchtsäure (AHA)']);
const PURGE_DAYS = 42; // 4–6 Wochen
const IRRITATION_ARTS = new Set(['Brennen', 'Stechen/Kribbeln', 'Spannen', 'Trockenheit/Schuppen', 'Rötung nach dem Auftragen']);

function strongIn(product) {
  const out = new Map(); // Gruppe → { ingredient, conc }
  for (const ing of product?.ingredients || []) {
    const g = activeGroup(ing.name);
    if (!g || !STRONG_LABEL[g] || out.has(g)) continue;
    const conc = (product.concentrations?.[ing.key] ?? ing.conc ?? '').toString().trim();
    out.set(g, { ingredient: ing.name, conc });
  }
  return out;
}

function exposureByDay(sessions, productsById, days = []) {
  const m = new Map();
  for (const d of days) {
    if (d.rasur !== true) continue;
    if (!m.has(d.date)) m.set(d.date, []);
    m.get(d.date).push({ group: 'Rasur', ingredient: null, conc: '', productId: null, product: null, date: d.date, slot: null });
  }
  for (const s of sessions) {
    for (const e of s.products || []) {
      const p = productsById.get(e.id);
      if (!p) continue;
      for (const [group, x] of strongIn(p)) {
        if (!m.has(s.date)) m.set(s.date, []);
        m.get(s.date).push({ group, ...x, productId: p.id, product: p.name, date: s.date, slot: s.slot });
      }
    }
  }
  return m;
}

// Anwendungen in den 48 Stunden vor einem Morgen: gestern und vorgestern
function windowFor(date, expo) {
  return [...(expo.get(addDaysStr(date, -1)) || []), ...(expo.get(addDaysStr(date, -2)) || [])];
}

function newPerDay(pimples) {
  const m = new Map();
  for (const p of pimples) if (isPimple(p) && p.firstDate) m.set(p.firstDate, (m.get(p.firstDate) || 0) + 1);
  return m;
}

// Tage mit Fotos; der allererste zählt nicht (da werden alle schon vorhandenen Pickel markiert)
function observedDays(maps) {
  const d = [...new Set(maps.map((m) => m.date))].sort();
  return d.slice(1);
}

function poissonTail(k, lam) {
  let term = Math.exp(-lam), cdf = 0;
  for (let i = 0; i < k; i++) { cdf += term; term *= lam / (i + 1); }
  return Math.max(0, 1 - cdf);
}

const WHEN_DAY = { 1: 'gestern', 2: 'vorgestern' };
function whenText(useDate, date, slot) {
  const day = WHEN_DAY[dayDiff(useDate, date)] || fmtShort(useDate);
  return slot ? `${day} ${slot === 'morgen' ? 'morgens' : 'abends'}` : day;
}

function summarizeWindow(win, date, firstUseMap) {
  const by = new Map();
  for (const u of win) {
    if (!by.has(u.group)) by.set(u.group, { group: u.group, label: IRRITANT_LABEL[u.group], ingredient: u.ingredient, products: new Map(), uses: [], start: null });
    const g = by.get(u.group);
    if (u.productId) g.products.set(u.productId, u.conc ? `${u.product} (${u.conc}${/%$/.test(u.conc) ? '' : ' %'})` : u.product);
    g.uses.push(whenText(u.date, date, u.slot));
    const f = firstUseMap.get(u.productId);
    if (f && (!g.start || f < g.start)) g.start = f;
  }
  return [...by.values()].map((g) => ({
    group: g.group, label: g.label, ingredient: g.ingredient, products: [...g.products.values()],
    uses: [...new Set(g.uses)], nUses: g.uses.length, daysSinceStart: g.start ? dayDiff(g.start, date) : null,
  }));
}

// Neue Pickel an einem Tag deutlich über dem Üblichen? Mit möglichen Auslösern und Einordnung.
// Zeigt die Haut Zeichen einer Reizung, wird der Schub der Reizung zugeordnet – nicht der
// übrigen Pflege (z. B. reichhaltigen Cremes). Solche Tage tragen ev.irritation = true.
// ctx: { maps, pimples, sessions, productsById, firstUseMap, feelings, days }
export function flareForDay(date, ctx) {
  const { maps, pimples, sessions, productsById, firstUseMap, feelings = [], days = [] } = ctx;
  const obs = observedDays(maps);
  if (!obs.includes(date)) return null;
  const perDay = newPerDay(pimples);
  const n = perDay.get(date) || 0;
  if (n < 2) return null;
  const expo = exposureByDay(sessions, productsById, days);
  const prior = obs.filter((d) => d < date && dayDiff(d, date) <= 28);
  let base = prior.filter((d) => !windowFor(d, expo).length), mixed = false;
  if (base.length < 5) { base = prior; mixed = true; }
  if (base.length < 4) return { ready: false, n, have: base.length, need: 4 };
  const sum = base.reduce((s, d) => s + (perDay.get(d) || 0), 0);
  const lam = (sum + 0.5) / (base.length + 1);
  if (poissonTail(n, lam) >= 0.05) return null;

  const strong = summarizeWindow(windowFor(date, expo), date, firstUseMap);
  // übrige Pflege vom Vortag (ohne starke Wirkstoffe); neue Produkte gesondert
  const others = [], newOnes = [];
  const seen = new Set();
  for (const ses of sessions.filter((x) => dayDiff(x.date, date) === 1)) {
    for (const e of ses.products || []) {
      const pr = productsById.get(e.id);
      if (!pr || seen.has(pr.id) || strongIn(pr).size) continue;
      seen.add(pr.id);
      const first = firstUseMap.get(pr.id);
      if (first && dayDiff(first, date) <= 5) newOnes.push(pr.name);
      others.push(first && dayDiff(first, date) <= 5 ? `${pr.name} (neu)` : pr.name);
    }
  }
  const strongProducts = new Set(strong.flatMap((g) => g.products.map((x) => x.replace(/ \([^)]*\)$/, ''))));

  // Zeichen einer gereizten Haut bzw. geschwächten Hautbarriere
  const signs = [];
  for (const m of maps.filter((x) => x.date === date || x.date === addDaysStr(date, -1))) {
    const ir = irritationForMap(maps, m);
    if (ir.ready && ir.zones.length) {
      signs.push(`Rötung über deinem Grundton (${ir.zones.map((z) => ZONE_LABELS[z.zone]).join(', ')})`);
      break;
    }
  }
  const felt = feelings.filter((f) => IRRITATION_ARTS.has(f.art) && dayDiff(f.date, date) >= 0 && dayDiff(f.date, date) <= 2);
  if (felt.length) signs.push(`Hautgefühl: ${[...new Set(felt.map((f) => f.art))].join(', ')}`);
  const earlier = pimples.filter((x) => isPimple(x) && x.firstDate < date && x.zone);
  const todays = pimples.filter((x) => isPimple(x) && x.firstDate === date && x.zone);
  if (earlier.length >= 8 && todays.length >= 2) {
    const share = {};
    for (const x of earlier) share[x.zone] = (share[x.zone] || 0) + 1 / earlier.length;
    const rare = todays.filter((x) => (share[x.zone] || 0) < 0.1);
    if (rare.length / todays.length >= 0.5) {
      signs.push(`an Stellen, wo du sonst selten Pickel hast (${[...new Set(rare.map((x) => ZONE_LABELS[x.zone]))].join(', ')})`);
    }
  }
  // Reizquellen: starke Wirkstoffe, Rasur, Produkte mit eingetragenem Brennen o. Ä.
  const irritants = strong.map((g) => g.label);
  for (const f of felt) {
    const p = f.productId && productsById.get(f.productId);
    if (p && !strongProducts.has(p.name)) irritants.push(`${p.name} (${f.art} eingetragen)`);
  }
  for (const nm of newOnes) irritants.push(`${nm} (neu)`);
  const strongUses = strong.filter((g) => g.group !== 'Rasur');
  const totalUses = strongUses.reduce((s, g) => s + g.nUses, 0);
  const load = strongUses.length >= 2 ? `${strongUses.length} starke Wirkstoffe innerhalb von 48 Stunden`
    : totalUses >= 3 ? `${totalUses} Anwendungen innerhalb von 48 Stunden` : null;
  const recent = strongUses.filter((g) => PURGE_GROUPS.has(g.group) && g.daysSinceStart != null && g.daysSinceStart <= PURGE_DAYS);

  const ev = { ready: true, date, n, expected: Math.round(lam * 10) / 10, baseDays: base.length, mixed, strong, others, irritation: false, assessment: null };
  if (signs.length) {
    ev.irritation = true;
    ev.assessment = { kind: 'reizung', signs, irritants: [...new Set(irritants)], load, sources: ['aadHabits'] };
  } else if (recent.length) {
    ev.assessment = { kind: 'anfang', group: recent[0].label, days: recent[0].daysSinceStart, load, sources: ['adapalene', 'purging'] };
  } else if (strong.length) {
    ev.assessment = { kind: 'moeglich', load, sources: ['aadHabits'] };
  }
  return ev;
}

function diffCI(a, b, iters = 1000) {
  let s = 99991 >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const res = [];
  for (let k = 0; k < iters; k++) {
    let sa = 0, sb = 0;
    for (let i = 0; i < a.length; i++) sa += a[Math.floor(rnd() * a.length)];
    for (let i = 0; i < b.length; i++) sb += b[Math.floor(rnd() * b.length)];
    res.push(sa / a.length - sb / b.length);
  }
  res.sort((x, y) => x - y);
  return { diff: mean(a) - mean(b), lo: res[Math.floor(iters * 0.025)], hi: res[Math.floor(iters * 0.975)] };
}

// Je Wirkstoffgruppe: neue Pickel pro Tag nach der Anwendung gegen Tage ohne starken Wirkstoff
export function strongReport(ctx) {
  const { maps, pimples, sessions, productsById } = ctx;
  const obs = observedDays(maps);
  const perDay = newPerDay(pimples);
  const expo = exposureByDay(sessions, productsById, ctx.days || []);
  const none = [], groups = new Map();
  for (const d of obs) {
    const win = windowFor(d, expo);
    const v = perDay.get(d) || 0;
    if (!win.length) { none.push(v); continue; }
    for (const g of new Set(win.map((u) => u.group))) {
      if (!groups.has(g)) groups.set(g, { days: [], products: new Set() });
      groups.get(g).days.push({ d, v });
      for (const u of win) if (u.group === g && u.product) groups.get(g).products.add(u.product);
    }
  }
  const usedGroups = new Set();
  for (const list of expo.values()) for (const u of list) usedGroups.add(u.group);
  const span = obs.length ? dayDiff(obs[0], obs.at(-1)) : 0;
  const rows = [...usedGroups].map((g) => {
    const x = groups.get(g);
    const exp = x ? x.days.map((e) => e.v) : [];
    const row = { group: g, label: IRRITANT_LABEL[g], products: x ? [...x.products] : [], nExp: exp.length, nNone: none.length };
    if (exp.length < 3 || none.length < 5) return { ...row, status: 'wenig' };
    const ci = diffCI(exp, none);
    return {
      ...row, ...ci, meanExp: mean(exp), meanNone: mean(none),
      status: exp.length >= 8 && none.length >= 8 && span >= 28 ? 'belastbar' : 'Tendenz',
      verdict: ci.lo > 0 ? 'mehr' : ci.hi < 0 ? 'weniger' : 'gleich',
    };
  });
  const flares = [];
  for (const d of obs.filter((x) => dayDiff(x, todayStr()) <= 28)) {
    const ev = flareForDay(d, ctx);
    if (ev?.ready) flares.push(ev);
  }
  return { rows, flares: flares.reverse(), nObs: obs.length };
}

// ---------------------------------------------------------------------------
// Verläufe: früh „Tendenz“, ab 4 Wochen „belastbar“
// ---------------------------------------------------------------------------
export function compareSeries(series) {
  // series: [{ date, v }] aufsteigend
  if (series.length < 2) return { status: 'wenig', have: series.length, need: 6 };
  const last = series.at(-1).date;
  const span = dayDiff(series[0].date, last);
  if (span >= 35) {
    const recent = series.filter((s) => dayDiff(s.date, last) < 7).map((s) => s.v);
    const old = series.filter((s) => { const d = dayDiff(s.date, last); return d >= 28 && d < 35; }).map((s) => s.v);
    if (recent.length >= 3 && old.length >= 3) {
      const r = pctChange(old, recent);
      if (r) return { status: recent.length >= 5 && old.length >= 5 ? 'belastbar' : 'Tendenz', refKind: 'weeks', ...r };
    }
  }
  if (series.length >= 6) {
    const h = Math.floor(series.length / 2);
    const r = pctChange(series.slice(0, h).map((s) => s.v), series.slice(h).map((s) => s.v));
    if (r) return { status: 'Tendenz', refKind: 'start', refRange: `${fmtShort(series[0].date)}–${fmtShort(series[h - 1].date)}`, ...r };
  }
  return { status: 'wenig', have: series.length, need: 6 };
}
function fmtShort(s) { const [, m, d] = s.split('-').map(Number); return `${d}.${m}.`; }

export async function computeReport() {
  const [maps, pimples, sessions, products, days, feelings] = await Promise.all([
    allMaps(), loadPimples(), db.getAll('sessions'), db.getAll('products'), db.getAll('days'), db.getAll('feelings'),
  ]);
  const vec = await chromoVectors(maps);
  const mornings = maps.filter((m) => m.slot === 'morgen');
  const metric = chooseMetric(mornings, vec);
  const redness = {};
  for (const zone of ZONE_KEYS) {
    const series = mornings.map((m) => ({ date: m.date, v: zoneValue(m, zone, metric, vec) })).filter((s) => s.v != null);
    redness[zone] = compareSeries(series);
  }
  await updateMarks(pimples, maps);
  const live = pimples.filter(isPimple);
  const ownMarks = pimples.filter((p) => !p.deleted && p.kind === 'mal');
  const healed = live.filter((p) => p.healedDate);
  const heal = healed.map((p) => dayDiff(p.firstDate, p.healedDate));
  const faded = healed.filter((p) => p.fadedDate && p.markType && p.markType !== 'kein Mal');
  const fade = faded.map((p) => dayDiff(p.healedDate, p.fadedDate));
  const today = todayStr();
  const lastWeek = live.filter((p) => dayDiff(p.firstDate, today) < 7).length;
  const firstDates = live.map((p) => p.firstDate).sort();
  const spanDays = firstDates.length ? dayDiff(firstDates[0], today) : 0;
  const weeksBefore = Math.floor((spanDays - 7) / 7);
  const before = weeksBefore >= 1 ? live.filter((p) => { const d = dayDiff(p.firstDate, today); return d >= 7 && d < 7 + weeksBefore * 7; }).length / weeksBefore : null;
  const zonesCount = {};
  for (const p of live) if (p.zone) zonesCount[p.zone] = (zonesCount[p.zone] || 0) + 1;

  const productsById = new Map(products.map((p) => [p.id, p]));
  const firstUseMap = firstUse(sessions);
  const events = [];
  for (const m of maps.filter((x) => dayDiff(x.date, today) <= 14)) {
    const ir = irritationForMap(maps, m);
    if (ir.ready && ir.zones.length) events.push({ map: m, zones: ir.zones, causes: causesBefore(m, { days, sessions, productsById, firstUseMap }) });
  }
  events.reverse();

  // Grundton auf Nase und Wangen über Wochen
  let rosacea = null;
  const nc = mornings.map((m) => ({ date: m.date, v: mean(['nase', 'wange_r', 'wange_l'].map((z) => m.zones?.[z]?.a).filter((x) => x != null)) })).filter((s) => Number.isFinite(s.v));
  if (nc.length && dayDiff(nc[0].date, nc.at(-1).date) >= 42) {
    const last = nc.at(-1).date;
    const rec = nc.filter((s) => dayDiff(s.date, last) < 14).map((s) => s.v);
    const old = nc.filter((s) => { const d = dayDiff(s.date, last); return d >= 28 && d < 56; }).map((s) => s.v);
    if (rec.length >= 5 && old.length >= 5 && median(rec) - median(old) > 1.5) rosacea = { delta: Math.round((median(rec) - median(old)) * 10) / 10 };
  }

  const strong = strongReport({ maps, pimples, sessions, productsById, firstUseMap, feelings, days });

  return {
    nMaps: maps.length, nMornings: mornings.length, metric, vec, redness, strong,
    pimples: {
      active: live.filter((p) => !p.healedDate).length, total: live.length, lastWeek, before, spanDays,
      heal: heal.length ? { ...meanCI(heal), status: heal.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      fade: fade.length ? { ...meanCI(fade), status: fade.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      marks: [...live, ...ownMarks].filter((p) => p.healedDate && p.markType && p.markType !== 'kein Mal' && !p.fadedDate).reduce((o, p) => { o[p.markType] = (o[p.markType] || 0) + 1; return o; }, {}),
      ownMarks: ownMarks.length,
      zones: zonesCount,
    },
    events, rosacea,
    lists: { maps, pimples, sessions, days, products }, // 3.9: für die Einfluss-Auswertung
  };
}

export { ZONE_LABELS, PIMPLE_TYPES };
