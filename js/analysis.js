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
import { reviewStart } from './influence.js';
import { loadSettings } from './settings.js';
import { isSpotProduct } from './types.js';
import { healExact, fadeExact, onsetKnown } from './healing.js';

// 3.10.0: Zinksalbe und Pickel-Patches kommen nur auf einzelne, schon vorhandene Pickel. Fürs ganze
// Gesicht (Einflüsse, „Davor“, neue Produkte, Reizquellen) zählen sie daher nicht.
// 3.13.0: Ausnahme: Zinksalbe „Auf ganzem Gesicht verteilt“ (whole) zählt wie jedes andere Produkt.
export function faceSessions(sessions, productsById) {
  return sessions.map((s) => {
    const ps = s.products || [];
    const keep = ps.filter((e) => e.whole || !isSpotProduct(productsById.get(e.id)));
    return keep.length === ps.length ? s : { ...s, products: keep };
  });
}

// 3.9.10: Ist die Erkennung aus, werden offene Vorschläge nicht angezeigt – dann dürfen sie auch keine
// Fotoserie als „noch nicht geprüft“ zurückhalten. Geprüfte Vorschläge bleiben (Ausgangsstand).
export function suggestionsForAnalysis(sugs, settings) {
  return settings?.detect === false ? sugs.filter((s) => s.status !== 'offen' && s.status !== 'ueberholt') : sugs;
}


const dayNumOfDate = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86400000);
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
    // neue Kartenversion → Bezugskarte aus derselben Serie neu bilden. 3.9.7: ohne Ausrichten – so
    // entsteht sie genau wie ursprünglich (gleicher Rahmen, alle Markierungen bleiben an ihrer Stelle).
    // 3.9.6 hatte sie an der alten ausgerichtet; war die 3.9.6-Karte falsch zusammengesetzt, wäre sie
    // es sonst weiter.
    if (blob && (ref.mv || 5) !== MAP_VERSION && sids.has(ref.sid)) {
      try {
        const comp = ref.sid === sid ? own : (await composeSession(ref.sid, await db.getAllByIndex('photos', 'session', ref.sid), false)).comp;
        if (comp) {
          const b = await imageDataToBlob(comp.imageData);
          const rec = { ...ref, mv: MAP_VERSION, align: null };
          await db.kvSet('mapRefImg', b);
          await db.kvSet('mapRef', rec);
          refImgCache = null;
          diag.log('karte', `Bezugskarte ${ref.sid} für Kartenversion ${MAP_VERSION} neu gebildet`);
          return { ...rec, blob: b };
        }
      } catch (e) { diag.log('karte', `Bezugskarte neu bilden fehlgeschlagen – ${diag.errText(e)}`); }
    }
    if (blob) return { ...ref, blob };
    if (ref.sid === sid) {
      const b = await imageDataToBlob(own.imageData);
      const rec = { ...ref, mv: MAP_VERSION, align: null };
      await db.kvSet('mapRefImg', b);
      await db.kvSet('mapRef', rec);
      return { ...rec, blob: b };
    }
    if (sids.has(ref.sid)) {
      const photos = await db.getAllByIndex('photos', 'session', ref.sid);
      const cs = await composeSession(ref.sid, photos, false);
      if (cs.comp) {
        const b = await imageDataToBlob(cs.comp.imageData);
        const rec = { ...ref, mv: MAP_VERSION, align: null };
        await db.kvSet('mapRefImg', b);
        await db.kvSet('mapRef', rec);
        diag.log('karte', `Bezugskarte ${ref.sid} neu gebildet`);
        return { ...rec, blob: b };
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
  const rec = { sid: best, sig: refSig, at: Date.now(), mv: MAP_VERSION };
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
      if (ref.sid === sid && ref.sig === sig) {
        // die Bezugsserie selbst: so, wie die Bezugskarte gebildet wurde (3.9.6: ggf. an der alten ausgerichtet)
        if (ref.align) { comp.imageData = await warpMap(comp.imageData, ref.align, zoneMask()); align = ref.align; }
      } else {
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
  // 3.9.1: Verschiebung des ganzen Gesichts (Median über alle Gesichtszellen) herausrechnen. Ist alles
  // gleichmäßig röter, liegt das meist am Licht (z. B. warmes Lampenlicht) – der Belichtungsausgleich
  // gleicht nur die Helligkeit an, nicht die Lichtfarbe. Vorher wurden dann überall „gerötete Flächen“
  // (rote Rechtecke) angezeigt, obwohl die Rötung im üblichen Bereich lag.
  const cz = cellZones(), face = [];
  for (let i = 0; i < G * G; i++) if (cz[i] >= 0 && Number.isFinite(delta[i])) face.push(delta[i]);
  const shift = face.length >= 50 ? median(face) : 0;
  const local = new Float32Array(G * G).fill(NaN);
  for (let i = 0; i < G * G; i++) if (Number.isFinite(delta[i])) local[i] = delta[i] - shift;
  delta.shift = shift;
  delta.local = local;
  return delta;
}
// Zelle deutlich röter als der Rest des Gesichts (gemessen am Grundton und seiner Schwankung)
const hotCell = (delta, i) => delta.local[i] > 1.5 && delta.local[i] > 2.5 * delta.spread[i];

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
      if (hotCell(delta, i)) { hot++; sumD += delta.local[i]; sumL += delta.level[i]; }
    }
    const now = map.zones?.[zone]?.a;
    const vals = base.map((m) => m.zones?.[zone]?.a).filter((x) => x != null);
    let whole = null;
    if (now != null && vals.length >= 4) {
      // 3.9.1: ganze Zone im Vergleich zum Rest des Gesichts (Lichtfarbe herausgerechnet)
      const m = median(vals), sp = Math.max(0.4, mad(vals)), d = now - m - delta.shift;
      if (d > Math.max(1.0, 2.5 * sp)) whole = { delta: d, pct: d / Math.abs(m) * 100 };
    }
    const share = n ? hot / n : 0;
    if (whole) zones.push({ zone, share: 1, delta: Math.round(whole.delta * 10) / 10, pct: Math.round(whole.pct) });
    else if (n >= 8 && share >= 0.1) zones.push({ zone, share: Math.round(share * 100) / 100, delta: Math.round(sumD / hot * 10) / 10, pct: Math.round(sumD / Math.max(1e-6, sumL) * 100) });
  });
  return { ready: true, zones, shift: Math.round(delta.shift * 10) / 10 };
}

// Größere gerötete Flächen: zusammenhängende Rasterzellen deutlich über dem Grundton
// 3.9.1: gleiche Regel wie bei „Röter als üblich“ (Schwankung des Grundtons, Lichtfarbe herausgerechnet);
// vorher reichte ein fester Abstand von 2,5 zum Grundton.
export function rednessAreas(delta, minCells = 12) {
  if (!delta) return [];
  const G = GRID, seen = new Uint8Array(G * G), areas = [];
  const mask = zoneMask(), cell = MAP_SIZE / G;
  for (let i = 0; i < G * G; i++) {
    if (seen[i] || !hotCell(delta, i)) continue;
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
        if (!seen[n] && hotCell(delta, n)) { seen[n] = 1; stack.push(n); }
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
    areas.push({ cells, zone, size: cells.length, mean: Math.round(mean(cells.map((c) => delta.local[c])) * 10) / 10 });
  }
  return areas;
}

// Mögliche Auslöser kurz vor einer Karte: Rasur und (neue) Produkte
// Was vor einer Karte passiert ist – nach Zeitpunkt gruppiert, das Nächstliegende zuerst.
// 3.9.2: Das Morgenfoto entsteht vor dem Waschen, der Rasur und der Morgenpflege. Davor liegen also
// nur der Vorabend und der Vortag. Vorher stand alles ohne Zeitangabe unter „Kurz vorher“ – das las
// sich, als wären Rasur und Pflege direkt vor dem Morgenfoto gewesen.
// → [{ when: 'heute morgens' | 'gestern abends' | 'gestern morgens', items: ['Rasur', 'Produkt (Retinoid)', …] }]
export function causesBefore(map, { days, sessions, productsById, firstUseMap }) {
  const prev = addDaysStr(map.date, -1);
  const dayRec = days.find((d) => d.date === map.date);
  const prevDay = days.find((d) => d.date === prev);
  const parts = map.slot === 'abend'
    ? [{ when: 'heute morgens', date: map.date, slot: 'morgen', rasur: dayRec?.rasur === true },
      { when: 'gestern abends', date: prev, slot: 'abend', rasur: false }]
    : [{ when: 'gestern abends', date: prev, slot: 'abend', rasur: false },
      { when: 'gestern morgens', date: prev, slot: 'morgen', rasur: prevDay?.rasur === true }];
  const groups = [];
  for (const part of parts) {
    const items = part.rasur ? [{ text: 'Rasur', strong: true }] : [];
    const ses = sessions.find((x) => x.date === part.date && x.slot === part.slot);
    for (const e of ses?.products || []) {
      const p = productsById.get(e.id);
      if (!p) continue;
      const first = firstUseMap.get(e.id);
      const isNew = first && dayDiff(first, map.date) <= 5;
      const gr = [...strongIn(p).keys()].map((g) => STRONG_SHORT[g]);
      const extra = [...gr, ...(isNew ? ['neu'] : [])];
      items.push({ text: extra.length ? `${p.name} (${extra.join(', ')})` : p.name, strong: gr.length > 0 || isNew });
    }
    if (items.length) groups.push({ when: part.when, items: items.sort((a, b) => Number(b.strong) - Number(a.strong)).map((x) => x.text) });
  }
  return groups;
}
// 3.9.6: nur mögliche Reizquellen davor, kurz (Rasur, starke Wirkstoffe, neues Produkt) – ohne Produktliste
export function irritantsBefore(map, ctx) {
  const out = new Set();
  const prev = addDaysStr(map.date, -1);
  const parts = map.slot === 'abend' ? [[map.date, 'morgen'], [prev, 'abend']] : [[prev, 'abend'], [prev, 'morgen']];
  for (const [date, slot] of parts) {
    if (slot === 'morgen' && ctx.days.find((d) => d.date === date)?.rasur === true) out.add('Rasur');
    const ses = ctx.sessions.find((x) => x.date === date && x.slot === slot);
    for (const e of ses?.products || []) {
      const p = ctx.productsById.get(e.id);
      if (!p) continue;
      for (const g of strongIn(p).keys()) out.add(STRONG_SHORT[g]);
      const first = ctx.firstUseMap.get(e.id);
      if (first && dayDiff(first, map.date) <= 5) out.add('neues Produkt');
    }
  }
  return [...out];
}
export function causesText(groups) {
  return groups.map((g) => `${g.when}: ${g.items.join(', ')}`).join(' · ');
}

// ---------------------------------------------------------------------------
// Pickel und Pickelmale
// ---------------------------------------------------------------------------
export function zoneAt(u, v) {
  const mask = zoneMask();
  const x = Math.min(MAP_SIZE - 1, Math.max(0, Math.round(u * MAP_SIZE)));
  const y = Math.min(MAP_SIZE - 1, Math.max(0, Math.round(v * MAP_SIZE)));
  const z = mask[y * MAP_SIZE + x];
  if (z === -3) return 'stirn'; // 3.9.6: obere Stirn (wird nicht gemessen, gehört aber zur Stirn)
  return z >= 0 ? ZONE_KEYS[z] : null;
}

// Einträge mit kind === 'mal' sind selbst markierte Pickelmale (healedDate = Tag des Markierens).
// Sie zählen nicht als Pickel.
export const isPimple = (p) => !p.deleted && p.kind !== 'mal';

// Pickel, die zu einem Zeitpunkt aktiv sind bzw. ein sichtbares Mal hinterlassen.
// 3.9.1: mit Tageszeit – auf der Morgenkarte fehlen Pickel, die erst am Abend desselben Tages markiert wurden.
export function pimplesAt(pimples, date, slot = null) {
  const active = [], marks = [];
  for (const p of pimples) {
    if (p.deleted || p.firstDate > date) continue;
    if (slot === 'morgen' && p.firstDate === date && p.firstSlot === 'abend') continue;
    if (!p.healedDate || p.healedDate > date) active.push(p);
    // 3.9.6: ein Mal bleibt, bis „Mal ist verschwunden“ gewählt wurde – die Messung blendet nichts mehr aus
    else if (!p.fadedDate || p.fadedDate > date) marks.push(p);
  }
  return { active, marks };
}

// 3.9.4: Pickel, der an dieser Stelle in den letzten REFLARE_DAYS Tagen als abgeheilt markiert wurde.
// Kommt dort wieder einer, fragt die App, ob es derselbe ist (doch nicht abgeheilt).
export const REFLARE_DAYS = 30, REFLARE_R = 0.03;
export function healedNear(pimples, u, v, date) {
  let best = null, bd = REFLARE_R;
  for (const p of pimples) {
    if (!isPimple(p) || !p.healedDate || p.healedDate > date || p.firstDate > date) continue;
    if (dayDiff(p.healedDate, date) > REFLARE_DAYS) continue;
    const d = Math.hypot(p.u - u, p.v - v);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
// „Doch nicht abgeheilt“: alles, was beim Abheilen gesetzt wurde, zurücknehmen
export function unheal(p) {
  p.healedDate = null; p.marks = {}; p.markType = null; p.fadedDate = null; delete p.markColor; delete p.healedFrom; delete p.fadedFrom;
  return p;
}

const RED = 1.5, BROWN = -2.0;
export function markKind(m) {
  if (!m) return null;
  const red = m.da >= RED, brown = m.dL <= BROWN;
  return red && brown ? 'rot-braun' : red ? 'rot' : brown ? 'braun' : 'kein Mal';
}

// Pickelmale nachmessen (Morgenkarten bevorzugt, weil die Haut dann am ruhigsten ist).
// 3.9.6: Die Messung bestimmt nur noch die Farbe eines abgeheilten Pickels (rot/braun). Ausgeblendet
// wird ein Mal nur, wenn „Mal ist verschwunden“ gewählt wurde. Vorher galt ein Mal als verschwunden,
// sobald die Messung zweimal nacheinander (bei abgeheilten Pickeln schon einmal) keinen Unterschied
// zur Umgebung fand – bei kleinen Malen reichte dafür eine Verschiebung um wenige Bildpunkte.
const MARK_COLORS = ['rot', 'braun', 'rot-braun'];
export async function updateMarks(pimples, maps) {
  const changed = [];
  const sids = await db.photoSessionIds();
  for (const p of pimples) {
    let dirty = false;
    // 3.9.8: Messungen gehören zu einer Kartenversion; neue Version → neu messen. (3.9.6/3.9.7 haben
    // stattdessen die Messungen aller noch nicht neu berechneten Karten gelöscht.)
    if (p.mv !== MAP_VERSION) { p.marks = {}; p.mv = MAP_VERSION; dirty = true; }
    // Messungen von Karten, deren Fotos gelöscht sind, zählen nicht mehr
    for (const k of Object.keys(p.marks || {})) if (!sids.has(k)) { delete p.marks[k]; dirty = true; }
    // 3.9.13: Die Farbe eines Pickelmals ist immer die gewählte (Standard rot) – auch bei abgeheilten Pickeln.
    // Vorher setzte bei ihnen die Messung die Farbe, und zwar die erste: Sie stammte oft noch vom Morgen des
    // Abheiltags (Pickel noch da) oder von einer dunklen Kruste – das Mal wurde dann dauerhaft „braun“.
    if (!p.deleted && p.healedDate && !p.fadedDate) {
      const c = p.markColor || 'rot';
      if (p.markType !== c) { p.markType = c; dirty = true; }
    }
    if (dirty) { await db.put('pimples', p); changed.push(p.id); }
  }
  await undoRestore(pimples, maps, sids);
  return changed;
}

// Rücknahme der Einblendung aus 3.9.6 (einmalig).
// 3.9.6 hat Male wieder eingeblendet, die die App früher selbst ausgeblendet hatte – auf Wunsch von
// Laurits zurückgenommen. Die Messungen von damals hatte 3.9.6 gelöscht; 3.9.7 hat darum nur einen Teil
// erkannt. 3.9.8: Sobald alle Karten bis zum Tag des Updates neu berechnet sind (gleiche Fotowahl wie
// vor 3.9.6), wird jedes damals sichtbare Mal dort nachgemessen und mit der alten Regel geprüft:
// abgeheilter Pickel – erste Messung ohne Mal → ab dem Abheilen aus; danach (bzw. bei selbst
// markierten nach der ersten messbaren) zweimal nacheinander ohne Mal → ab dort aus.
// Nur Einträge von vor 3.9.6 und nur Karten bis zum Tag des Updates – also genau der Stand davor.
// „Mal ist verschwunden“, das seitdem gewählt wurde, bleibt; neue Male blendet die App nicht mehr aus.
function oldRule(p, list) {
  const series = [...list].sort((a, b) => a.date.localeCompare(b.date));
  if (!series.length) return null;
  const kinds = series.map(markKind);
  if (p.kind !== 'mal' && kinds[0] === 'kein Mal') return p.healedDate;
  const first = p.kind === 'mal' ? kinds.findIndex((k) => k !== 'kein Mal') : 0;
  if (first < 0) return null;
  for (let i = first + 1; i < series.length - 1; i++) if (kinds[i] === 'kein Mal' && kinds[i + 1] === 'kein Mal') return series[i].date;
  return null;
}
function logbookDay(ts) {
  const d = new Date(ts);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
let undoBusy = false;
async function undoRestore(pimples, maps, sids) {
  if (undoBusy) return;
  const fix = await db.kvGet('fadeFix396');
  if (!fix || !(fix.n > 0)) return;
  let st = await db.kvGet('fadeUndo398');
  if (st?.complete) return;
  undoBusy = true;
  try {
    const cutoff = logbookDay(fix.at);
    if (!st) {
      st = {
        at: Date.now(), cutoff,
        cand: pimples.filter((p) => !p.deleted && p.healedDate && !p.fadedDate && p.healedDate <= cutoff && !(p.createdAt > fix.at)).map((p) => p.id),
      };
      await db.kvSet('fadeUndo398', st);
    }
    // erst, wenn alle Karten bis zum Stichtag in der aktuellen Version da sind (höchstens 6 Stunden warten)
    const ready = new Set((await db.getAll('maps')).filter((m) => m.version === MAP_VERSION).map((m) => m.sessionId));
    const missing = [...sids].filter((s) => s.slice(0, 10) <= cutoff && !ready.has(s));
    if (missing.length && Date.now() - st.at < 6 * 3600e3) return;
    const byId = new Map(pimples.map((p) => [p.id, p]));
    const usable = maps.filter((m) => m.date <= cutoff);
    const todo = [];
    for (const id of st.cand) {
      const p = byId.get(id);
      if (!p || p.deleted || !p.healedDate || p.fadedDate) continue; // inzwischen selbst geändert
      let need = usable.filter((m) => m.date >= p.healedDate && m.slot === 'morgen');
      if (!need.length) need = usable.filter((m) => m.date >= p.healedDate);
      if (need.length) todo.push({ p, need, series: [] });
    }
    // jede Karte nur einmal laden
    const bySid = new Map();
    for (const t of todo) for (const m of t.need) {
      if (!bySid.has(m.sessionId)) bySid.set(m.sessionId, { m, list: [] });
      bySid.get(m.sessionId).list.push(t);
    }
    for (const { m, list } of bySid.values()) {
      let img;
      try { img = await mapImage(m); } catch (e) { continue; }
      for (const t of list) { const r = measureSpot(img, t.p.u, t.p.v); if (r) t.series.push({ date: m.date, ...r }); }
    }
    let n = 0;
    for (const t of todo) {
      const f = oldRule(t.p, t.series);
      if (!f) continue;
      t.p.fadedDate = f;
      if (t.p.kind !== 'mal' && f === t.p.healedDate) t.p.markType = 'kein Mal';
      await db.put('pimples', t.p);
      n++;
    }
    await db.kvSet('fadeUndo398', { ...st, complete: true, n, checked: todo.length, missing: missing.length, doneAt: Date.now() });
    diag.log('karte', `${n} von ${todo.length} geprüften Pickelmalen wieder ausgeblendet (nachgemessen; 3.9.6 hatte ${fix.n} eingeblendet${missing.length ? `, ${missing.length} Karten fehlten` : ''})`);
  } finally { undoBusy = false; }
}

// ---------------------------------------------------------------------------
// Mehr neue Pickel als üblich (Schub) – je Fotoserie
// Starke Wirkstoffe und Rasur können die Haut reizen; laut AAD kann jede Reizung der Haut mehr
// Pickel bringen. Retinoide und Säuren können außerdem in den ersten Wochen eine
// Anfangsverschlechterung („Purging“) auslösen.
// 3.9.1: je Fotoserie statt je Tag. Das Morgenfoto entsteht vor dem Waschen und vor der Rasur –
// was morgens passiert, zeigt sich frühestens am Abendfoto desselben Tages. Vorher zählte ein Tag
// (Morgen- und Abendfoto zusammen) gegen Anwendungen von gestern/vorgestern, die Rasur und
// Morgenpflege desselben Tages fehlten also. Die Pickel der ersten geprüften Serie (Ausgangsstand)
// zählen nicht als neu.
// ---------------------------------------------------------------------------
// 3.9.12: Azelainsäure dazu – Brennen, Schmerzen und Juckreiz an der Auftragsstelle sind laut Fachinformation
// (Finacea 15 % Gel) sehr häufig (≥ 1/10), Trockenheit häufig. Nicht als „Purging“-Gruppe: dafür fehlen Belege.
export const STRONG_LABEL = {
  'Retinoid': 'Retinoid',
  'Säure (BHA)': 'Salicylsäure (BHA)',
  'Fruchtsäure (AHA)': 'Fruchtsäure (AHA)',
  'Benzoylperoxid': 'Benzoylperoxid',
  'Azelainsäure': 'Azelainsäure',
};
const STRONG_SHORT = { 'Retinoid': 'Retinoid', 'Säure (BHA)': 'Salicylsäure', 'Fruchtsäure (AHA)': 'Fruchtsäure', 'Benzoylperoxid': 'Benzoylperoxid', 'Azelainsäure': 'Azelainsäure' };
// Reizquellen: starke Wirkstoffe und Rasur
export const IRRITANT_LABEL = { ...STRONG_LABEL, Rasur: 'Rasur' };
const PURGE_GROUPS = new Set(['Retinoid', 'Säure (BHA)', 'Fruchtsäure (AHA)']);
const PURGE_DAYS = 42; // 4–6 Wochen
const WIN_BLOCKS = 4;   // 48 Stunden = 4 Blöcke (Tag/Nacht)
const MAX_GAP = 4;      // länger ohne geprüfte Serie → nicht auswertbar

// Gruppe eines Inhaltsstoffs: gespeicherte Einordnung (3.9.1: Säuren in kleiner Menge haben keine), sonst nach Namen
const groupOf = (ing) => (ing.minor ? null : ing.group !== undefined ? ing.group : activeGroup(ing.name));
function strongIn(product) {
  const out = new Map(); // Gruppe → { ingredient, conc }
  for (const ing of product?.ingredients || []) {
    const g = groupOf(ing);
    if (!g || !STRONG_LABEL[g] || out.has(g)) continue;
    const conc = (product.concentrations?.[ing.key] ?? ing.conc ?? '').toString().trim();
    out.set(g, { ingredient: ing.name, conc });
  }
  return out;
}

const dayNumOf = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86400000);
const blockOfS = (date, slot) => dayNumOf(date) * 2 + (slot === 'abend' ? 1 : 0);
const blockDateS = (b) => new Date(Math.floor(b / 2) * 86400000).toISOString().slice(0, 10);

// Reizquellen je Block: Morgenpflege und Rasur → Tag-Block, Abendpflege → Nacht-Block
function exposureByBlock(sessions, productsById, days = []) {
  const m = new Map();
  const add = (b, x) => { if (!m.has(b)) m.set(b, []); m.get(b).push(x); };
  for (const d of days) if (d.rasur === true) add(blockOfS(d.date, 'morgen'), { group: 'Rasur', ingredient: null, conc: '', productId: null, product: null, date: d.date, slot: 'morgen', rasur: true });
  for (const s of sessions) {
    for (const e of s.products || []) {
      const p = productsById.get(e.id);
      if (!p) continue;
      for (const [group, x] of strongIn(p)) add(blockOfS(s.date, s.slot), { group, ...x, productId: p.id, product: p.name, date: s.date, slot: s.slot });
    }
  }
  return m;
}
function windowFor(b, expo) {
  const out = [];
  for (let k = 1; k <= WIN_BLOCKS; k++) out.push(...(expo.get(b - k) || []));
  return out;
}

// Geprüfte Fotoserien (Block-Nummern) ab dem Ausgangsstand und neue Pickel je Serie
function observedSessions(maps, pimples, suggestions = []) {
  const open = new Set(suggestions.filter((x) => x.status === 'offen' || x.status === 'ueberholt').map((x) => x.sessionId));
  const startB = reviewStart(pimples, suggestions);
  const obs = [...new Set(maps.filter((m) => !open.has(m.sessionId)).map((m) => blockOfS(m.date, m.slot)))]
    .filter((b) => startB == null || b >= startB).sort((a, b) => a - b);
  const newAt = new Map(), idsAt = new Map();
  for (const p of pimples) {
    if (!isPimple(p) || !p.firstDate) continue;
    const b0 = blockOfS(p.firstDate, p.firstSlot || 'morgen');
    const b = obs.find((x) => x >= b0);
    if (b == null) continue;
    newAt.set(b, (newAt.get(b) || 0) + 1);
    if (!idsAt.has(b)) idsAt.set(b, []);
    idsAt.get(b).push(p);
  }
  // auswertbar: nicht die erste Serie (Ausgangsstand), vorige geprüfte Serie höchstens 2 Tage davor
  const evals = [];
  for (let i = 1; i < obs.length; i++) {
    const gap = obs[i] - obs[i - 1];
    if (gap <= MAX_GAP) evals.push({ b: obs[i], gap, n: newAt.get(obs[i]) || 0 });
  }
  return { obs, evals, newAt, idsAt, startB };
}

function poissonTail(k, lam) {
  let term = Math.exp(-lam), cdf = 0;
  for (let i = 0; i < k; i++) { cdf += term; term *= lam / (i + 1); }
  return Math.max(0, 1 - cdf);
}

const WHEN_DAY = { 0: 'heute', 1: 'gestern', 2: 'vorgestern' };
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
    g.uses.push(u.rasur ? whenText(u.date, date, null) : whenText(u.date, date, u.slot));
    const f = firstUseMap.get(u.productId);
    if (f && (!g.start || f < g.start)) g.start = f;
  }
  return [...by.values()].map((g) => ({
    group: g.group, label: g.label, ingredient: g.ingredient, products: [...g.products.values()],
    uses: [...new Set(g.uses)], nUses: g.uses.length, daysSinceStart: g.start ? dayDiff(g.start, date) : null,
  }));
}

// Neue Pickel bei einer Fotoserie deutlich über dem Üblichen? Mit möglichen Auslösern und Einordnung.
// Zeigt die Haut Zeichen einer Reizung, wird der Schub der Reizung zugeordnet – nicht der
// übrigen Pflege (z. B. reichhaltigen Cremes). Solche Serien tragen ev.irritation = true.
// ctx: { maps, pimples, sessions, productsById, firstUseMap, days, suggestions }
export function flareFor(date, slot, ctx, pre = null) {
  const { maps, pimples, sessions, productsById, firstUseMap, days = [], suggestions = [] } = ctx;
  const O = pre?.O || observedSessions(maps, pimples, suggestions);
  const b = blockOfS(date, slot);
  const me = O.evals.find((e) => e.b === b);
  if (!me || me.n < 2) return null;
  const expo = pre?.expo || exposureByBlock(sessions, productsById, days);
  // Vergleich: geprüfte Serien der letzten 28 Tage ohne Reizquelle in den 48 Stunden davor
  const prior = O.evals.filter((e) => e.b < b && b - e.b <= 56);
  let base = prior.filter((e) => !windowFor(e.b, expo).length), mixed = false;
  if (base.length < 6) { base = prior; mixed = true; }
  if (base.length < 6) return { ready: false, n: me.n, have: base.length, need: 6 };
  const lamBlock = (base.reduce((s, e) => s + e.n, 0) + 0.5) / (base.reduce((s, e) => s + e.gap, 0) + 1);
  const lam = lamBlock * me.gap;
  if (poissonTail(me.n, lam) >= 0.05) return null;

  const strong = summarizeWindow(windowFor(b, expo), date, firstUseMap);
  // 3.9.12: neue Produkte (seit höchstens 5 Tagen) im selben 48-Stunden-Fenster wie die starken Wirkstoffe,
  // mit Zeitpunkt – vorher nur 24 Stunden und nur angezeigt, wenn sonst nichts dastand.
  const newMap = new Map();
  for (const ses of sessions.filter((x) => { const d = b - blockOfS(x.date, x.slot); return d >= 1 && d <= WIN_BLOCKS; })) {
    for (const e of ses.products || []) {
      const pr = productsById.get(e.id);
      const first = pr && firstUseMap.get(pr.id);
      if (!first || dayDiff(first, date) > 5) continue;
      if (!newMap.has(pr.id)) newMap.set(pr.id, { name: pr.name, uses: [] });
      newMap.get(pr.id).uses.push(whenText(ses.date, date, ses.slot));
    }
  }
  const newOnes = [...newMap.values()].map((x) => ({ ...x, uses: [...new Set(x.uses)] }));
  // übrige Pflege in den 24 Stunden davor (ohne starke Wirkstoffe und ohne neue Produkte)
  const others = [];
  const seen = new Set();
  for (const ses of sessions.filter((x) => { const d = b - blockOfS(x.date, x.slot); return d >= 1 && d <= 2; })) {
    for (const e of ses.products || []) {
      const pr = productsById.get(e.id);
      if (!pr || seen.has(pr.id) || strongIn(pr).size || newMap.has(pr.id)) continue;
      seen.add(pr.id);
      others.push(pr.name);
    }
  }

  // Zeichen einer gereizten Haut bzw. geschwächten Hautbarriere: diese und die vorige Karte
  const signs = [];
  for (const m of maps.filter((x) => { const d = b - blockOfS(x.date, x.slot); return d >= 0 && d <= 2; })) {
    const ir = irritationForMap(maps, m);
    if (ir.ready && ir.zones.length) {
      signs.push(`Rötung über deinem Grundton (${ir.zones.map((z) => ZONE_LABELS[z.zone]).join(', ')})`);
      break;
    }
  }
  const todays = (O.idsAt.get(b) || []).filter((x) => x.zone);
  const earlier = pimples.filter((x) => isPimple(x) && x.zone && x.firstDate && blockOfS(x.firstDate, x.firstSlot || 'morgen') < b - me.gap + 1 && !todays.includes(x));
  if (earlier.length >= 8 && todays.length >= 2) {
    const share = {};
    for (const x of earlier) share[x.zone] = (share[x.zone] || 0) + 1 / earlier.length;
    const rare = todays.filter((x) => (share[x.zone] || 0) < 0.1);
    if (rare.length / todays.length >= 0.5) {
      signs.push(`an Stellen, wo du sonst selten Pickel hast (${[...new Set(rare.map((x) => ZONE_LABELS[x.zone]))].join(', ')})`);
    }
  }
  // Reizquellen: starke Wirkstoffe, Rasur, neue Produkte
  const irritants = strong.map((g) => g.label);
  for (const x of newOnes) irritants.push(`${x.name} (neu)`);
  const strongUses = strong.filter((g) => g.group !== 'Rasur');
  const totalUses = strongUses.reduce((s, g) => s + g.nUses, 0);
  const load = strongUses.length >= 2 ? `${strongUses.length} starke Wirkstoffe innerhalb von 48 Stunden`
    : totalUses >= 3 ? `${totalUses} Anwendungen innerhalb von 48 Stunden` : null;
  const recent = strongUses.filter((g) => PURGE_GROUPS.has(g.group) && g.daysSinceStart != null && g.daysSinceStart <= PURGE_DAYS);

  const ev = { ready: true, date, slot, n: me.n, expected: Math.round(lam * 10) / 10, baseN: base.length, mixed, strong, newOnes, others, irritation: false, assessment: null };
  if (signs.length) {
    ev.irritation = true;
    ev.assessment = { kind: 'reizung', signs, irritants: [...new Set(irritants)], load };
  } else if (recent.length) {
    ev.assessment = { kind: 'anfang', group: recent[0].label, days: recent[0].daysSinceStart, load };
  } else if (strong.length || newOnes.length) {
    ev.assessment = { kind: 'moeglich', load };
  }
  return ev;
}

export const __test_block = blockOfS; // nur für Tests

// Serien der letzten 4 Wochen mit deutlich mehr neuen Pickeln
export function flareReport(ctx) {
  const O = observedSessions(ctx.maps, ctx.pimples, ctx.suggestions || []);
  const expo = exposureByBlock(ctx.sessions, ctx.productsById, ctx.days || []);
  const todayB = blockOfS(todayStr(), 'abend');
  const flares = [];
  for (const e of O.evals.filter((x) => todayB - x.b <= 56)) {
    const date = blockDateS(e.b), slot = e.b % 2 ? 'abend' : 'morgen';
    const ev = flareFor(date, slot, ctx, { O, expo });
    if (ev?.ready) flares.push(ev);
  }
  return { flares: flares.reverse(), nObs: O.evals.length, startB: O.startB };
}

// ---------------------------------------------------------------------------
// Verläufe: früh „Tendenz“, ab 4 Wochen „belastbar“
// ---------------------------------------------------------------------------
// 3.9.1: Aufeinanderfolgende Tage ähneln sich (Licht, Haut). Der einfache Bootstrap tut so, als wären
// alle Tage unabhängig – der Bereich wird dann zu eng. Ausgleich: Bereich um den Faktor
// √((1+ρ)/(1−ρ)) weiten (ρ = Korrelation von Tag zu Tag über die ganze Reihe, höchstens 0,8).
// Ein echter Trend erhöht ρ ebenfalls – der Bereich wird dann eher zu weit als zu eng.
function lag1(v) {
  if (v.length < 6) return 0;
  const m = mean(v);
  let num = 0, den = 0;
  for (let i = 0; i < v.length; i++) { den += (v[i] - m) ** 2; if (i) num += (v[i] - m) * (v[i - 1] - m); }
  return den > 0 ? Math.max(0, Math.min(0.8, num / den)) : 0;
}
function widen(r, rho) {
  if (!r || !(rho > 0)) return r;
  const f = Math.sqrt((1 + rho) / (1 - rho));
  return { ...r, lo: r.pct - (r.pct - r.lo) * f, hi: r.pct + (r.hi - r.pct) * f, rho: Math.round(rho * 100) / 100 };
}
export function compareSeries(series) {
  // series: [{ date, v }] aufsteigend
  if (series.length < 2) return { status: 'wenig', have: series.length, need: 6 };
  const rho = lag1(series.map((s) => s.v));
  const last = series.at(-1).date;
  const span = dayDiff(series[0].date, last);
  if (span >= 35) {
    const recent = series.filter((s) => dayDiff(s.date, last) < 7).map((s) => s.v);
    const old = series.filter((s) => { const d = dayDiff(s.date, last); return d >= 28 && d < 35; }).map((s) => s.v);
    if (recent.length >= 3 && old.length >= 3) {
      const r = widen(pctChange(old, recent), rho);
      if (r) return { status: recent.length >= 5 && old.length >= 5 ? 'belastbar' : 'Tendenz', refKind: 'weeks', ...r };
    }
  }
  if (series.length >= 6) {
    const h = Math.floor(series.length / 2);
    const r = widen(pctChange(series.slice(0, h).map((s) => s.v), series.slice(h).map((s) => s.v)), rho);
    if (r) return { status: 'Tendenz', refKind: 'start', refRange: `${fmtShort(series[0].date)}–${fmtShort(series[h - 1].date)}`, ...r };
  }
  return { status: 'wenig', have: series.length, need: 6 };
}
function fmtShort(s) { const [, m, d] = s.split('-').map(Number); return `${d}.${m}.`; }

export async function computeReport() {
  const [maps, pimples, sessionsAll, products, days, sugsAll, settings] = await Promise.all([
    allMaps(), loadPimples(), db.getAll('sessions'), db.getAll('products'), db.getAll('days'), db.getAll('suggestions'), loadSettings(),
  ]);
  const sessions = faceSessions(sessionsAll, new Map(products.map((p) => [p.id, p])));
  const suggestions = suggestionsForAnalysis(sugsAll, settings);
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
  // 3.9.1: Ausgangsstand (bei der ersten Serie eingetragene, schon vorhandene Pickel) ist nicht „neu“,
  // und ihre Abheildauer ist unbekannt (sie bestanden schon vorher)
  const startB = reviewStart(pimples, suggestions);
  const atStart = (p) => startB != null && p.firstDate && (dayNumOfDate(p.firstDate) * 2 + (p.firstSlot === 'abend' ? 1 : 0)) <= startB;
  const fresh = live.filter((p) => !atStart(p));
  // 3.12.0: nur Dauern mit bekanntem Beginn und Ende – nicht nach Lücken ohne Fotoserie
  const known = onsetKnown(maps);
  const healed = fresh.filter((p) => p.healedDate && healExact(p) && known(p));
  const heal = healed.map((p) => dayDiff(p.firstDate, p.healedDate));
  // 3.9.6: „Mal ist verschwunden“ am Tag des Abheilens = kein Mal geblieben
  const faded = live.filter((p) => p.healedDate && p.fadedDate && p.fadedDate > p.healedDate && healExact(p) && fadeExact(p)); // Verblassen ist auch beim Ausgangsstand messbar
  const fade = faded.map((p) => dayDiff(p.healedDate, p.fadedDate));
  const today = todayStr();
  const lastWeek = fresh.filter((p) => dayDiff(p.firstDate, today) < 7).length;
  const startDate = startB != null ? new Date(Math.floor(startB / 2) * 86400000).toISOString().slice(0, 10) : null;
  const spanDays = startDate ? dayDiff(startDate, today) : 0;
  const weeksBefore = Math.floor((spanDays - 7) / 7);
  const before = weeksBefore >= 1 ? fresh.filter((p) => { const d = dayDiff(p.firstDate, today); return d >= 7 && d < 7 + weeksBefore * 7; }).length / weeksBefore : null;
  const zonesCount = {};
  for (const p of live) if (p.zone) zonesCount[p.zone] = (zonesCount[p.zone] || 0) + 1;

  const productsById = new Map(products.map((p) => [p.id, p]));
  const firstUseMap = firstUse(sessionsAll);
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

  const strong = flareReport({ maps, pimples, sessions, productsById, firstUseMap, days, suggestions });

  return {
    nMaps: maps.length, nMornings: mornings.length, metric, vec, redness, strong,
    pimples: {
      active: live.filter((p) => !p.healedDate).length, total: live.length, lastWeek, before, spanDays,
      heal: heal.length ? { ...meanCI(heal), status: heal.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      fade: fade.length ? { ...meanCI(fade), status: fade.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      marks: [...live, ...ownMarks].filter((p) => p.healedDate && !p.fadedDate).reduce((o, p) => { const t = p.kind === 'mal' ? (p.markColor || 'rot') : MARK_COLORS.includes(p.markType) ? p.markType : 'ohne Farbangabe'; o[t] = (o[t] || 0) + 1; return o; }, {}),
      ownMarks: ownMarks.length,
      zones: zonesCount,
    },
    events, rosacea,
    lists: { maps, pimples, sessions, days, products }, // 3.9: für die Einfluss-Auswertung
  };
}

export { ZONE_LABELS, PIMPLE_TYPES };
