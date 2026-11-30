// Auswertung für Version 2: Karten berechnen, Grundton, gereizte Haut,
// größere gerötete Flächen, Pickel und Pickelmale, Verläufe mit
// „Tendenz“ (früh, breiter Bereich) und „belastbar“ (ab 4 Wochen).

import * as db from './db.js';
import { loadImageLandmarker } from './capture.js';
import {
  MAP_VERSION, GRID, MAP_SIZE, ZONE_LABELS, loadPhotoCanvas, detectLandmarks, composeMap, measureMap,
  measureSpot, blobToImageData, imageDataToBlob, zoneMask, PIMPLE_TYPES,
} from './facemap.js';
import { ZONE_KEYS } from './facemesh-data.js';
import { chromophoreVectors, chromophores, median, mad, mean, pctChange, meanCI } from './color.js';
import { todayStr } from './util.js';
import { firstUse } from './knowledge.js';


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
const running = new Map();
export function ensureMap(sid, { force = false } = {}) {
  if (running.has(sid)) return running.get(sid);
  const job = (async () => {
    const photos = await db.getAllByIndex('photos', 'session', sid);
    const old = await db.get('maps', sid);
    if (!photos.length) { if (old) await db.del('maps', sid); return null; }
    const sig = photos.map((p) => p.id).sort().join(',');
    if (!force && old && old.version === MAP_VERSION && old.sig === sig) return old;
    const [date, slot] = [photos[0].date, photos[0].slot];
    let landmarker = null;
    const items = [];
    for (const ph of photos) {
      const can = await loadPhotoCanvas(ph.blob);
      let lm = ph.analysis?.lm;
      if (!ph.analysis) {
        landmarker = landmarker || await loadImageLandmarker();
        lm = await detectLandmarks(can, landmarker);
        ph.analysis = { lm, found: !!lm, at: Date.now() };
        await db.put('photos', ph);
      }
      if (lm) items.push({ id: ph.id, angle: ph.angle, canvas: can, lm });
    }
    if (!items.length) {
      const rec = { sessionId: sid, date, slot, version: MAP_VERSION, sig, error: 'Auf den Fotos wurde kein Gesicht erkannt.', createdAt: Date.now() };
      await db.put('maps', rec);
      return rec;
    }
    const comp = composeMap(items);
    const nMaps = await db.count('maps');
    const meas = measureMap(comp.imageData, { wantSamples: nMaps < 12 });
    const blob = await imageDataToBlob(comp.imageData);
    imageCache.set(sid, comp.imageData);
    const rec = {
      sessionId: sid, date, slot, version: MAP_VERSION, sig, blob,
      zones: meas.zones, grid: meas.grid, samples: meas.samples,
      gains: comp.gains, exposure: comp.exposure, coverage: Math.round(comp.coverage * 1000) / 1000,
      angles: items.map((i) => i.angle), missing: photos.length - items.length, createdAt: Date.now(),
    };
    await db.put('maps', rec);
    return rec;
  })().finally(() => running.delete(sid));
  running.set(sid, job);
  return job;
}

// Entschlüsselte Kartenbilder (für Fleck-Messungen), klein gehalten
const imageCache = new Map();
async function mapImage(map) {
  if (imageCache.has(map.sessionId)) return imageCache.get(map.sessionId);
  const img = await blobToImageData(map.blob);
  imageCache.set(map.sessionId, img);
  if (imageCache.size > 8) imageCache.delete(imageCache.keys().next().value);
  return img;
}

export async function allMaps() {
  return (await db.getAll('maps')).filter((m) => m.blob && m.version === MAP_VERSION).sort(byTime);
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
      out.push(isNew ? `${p.name} (neu)` : p.name);
    }
  }
  return out;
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
function markKind(m) {
  if (!m) return null;
  const red = m.da >= RED, brown = m.dL <= BROWN;
  return red && brown ? 'rot-braun' : red ? 'rot' : brown ? 'braun' : 'kein Mal';
}

// Pickelmale nachmessen (Morgenkarten bevorzugt, weil die Haut dann am ruhigsten ist)
export async function updateMarks(pimples, maps) {
  const changed = [];
  for (const p of pimples) {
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
    if (series.length) {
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
    allMaps(), db.getAll('pimples'), db.getAll('sessions'), db.getAll('products'), db.getAll('days'), db.getAll('feelings'),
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
  const live = pimples.filter((p) => !p.deleted);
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
  const types = {};
  for (const p of live) types[p.type || 'Weiß nicht'] = (types[p.type || 'Weiß nicht'] || 0) + 1;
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

  return {
    nMaps: maps.length, nMornings: mornings.length, metric, vec, redness,
    pimples: {
      active: live.filter((p) => !p.healedDate).length, total: live.length, lastWeek, before, spanDays,
      heal: heal.length ? { ...meanCI(heal), status: heal.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      fade: fade.length ? { ...meanCI(fade), status: fade.length >= 8 && spanDays >= 28 ? 'belastbar' : 'Tendenz' } : null,
      marks: live.filter((p) => p.healedDate && p.markType && p.markType !== 'kein Mal' && !p.fadedDate).reduce((o, p) => { o[p.markType] = (o[p.markType] || 0) + 1; return o; }, {}),
      types, zones: zonesCount,
    },
    events, rosacea,
  };
}

export { ZONE_LABELS, PIMPLE_TYPES };
