// Abheilen (3.11.0): Welche Produkte und Gewohnheiten gehen mit schnellerem Abheilen einher?
//
// Idee: Jeder Pickel wird ab dem Tag, an dem er markiert wurde, Tag für Tag verfolgt, bis er als
// abgeheilt markiert wird. Für jeden Tag zählt: Ist er heute abgeheilt (ja/nein)? Was wurde gestern oder
// heute benutzt – fürs ganze Gesicht (Pflege, Rasur) oder genau auf diesen Pickel (Zinksalbe,
// Pickel-Patch: Stelle auf ihm bzw. direkt daneben)? Daraus schätzt eine Poisson-Regression je Faktor, wie
// stark sich die Chance „heute abgeheilt“ ändert (diskrete Überlebenszeit-Analyse, „piecewise
// exponential“). Pickel, die noch nicht abgeheilt sind, zählen bis zur letzten Fotoserie mit
// (zensiert) – sonst würden langsam heilende Pickel fehlen.
// – Das Alter des Pickels geht als eigene Grundrate je Altersstufe ein (junge Pickel heilen selten).
// – Fehlende Pflege-Einträge: eigenes Kennzeichen statt „nichts benutzt“.
// – Vorannahme auf den Effekten (Schrumpfung zur Null) wie bei den neuen Pickeln.
// – Pickel des Ausgangsstands (erste geprüfte Serie) zählen nicht: ihr Beginn ist unbekannt.
// – Größe (3.11.0): „Großer Pickel“ geht als eigene Einflussgröße ein (ohne Angabe: eigenes Kennzeichen),
//   damit ein Mittel, das vor allem auf große Pickel kommt, nicht langsamer wirkt, als es ist.
// – Lücken (3.12.0): Pickel, die nach mehr als 2 Tagen ohne Fotoserie zuerst markiert wurden, zählen nicht (Beginn
//   unbekannt); „abgeheilt seit dem letzten Foto“ nach einer Lücke zählt bis zum letzten Tag mit Pickel.
// Grenzen: Ohne Größenangabe bzw. wenn alle großen Pickel behandelt werden, bleibt diese Verzerrung.
// Produkte, die jeden Tag benutzt werden, lassen sich nicht vergleichen.

import { fitBlockPoisson, reviewStart, blockOf } from './influence.js';
import { isSpotProduct } from './types.js';

const dayNum = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5);
const SD_FACTOR = 0.7, SD_AGE = 10, SD_MISSING = 1, SD_SIZE = 2;
export const HEAL_MIN = 3;        // je Faktor mind. 3 Abheilungen mit und 3 ohne
export const HEAL_MIN_TOTAL = 8;  // mindestens 8 abgeheilte Pickel insgesamt
const SPOT_R = 0.03;              // Stelle ohne Zuordnung zählt für Pickel in diesem Abstand (Kartenbreite)
const AGE_BINS = [2, 4, 7, 11, Infinity]; // Alter in Tagen: 1–2, 3–4, 5–7, 8–11, ab 12
const isPimple = (p) => p.kind !== 'mal';

// 3.12.0: Lücken ohne Fotoserie. „Abgeheilt“/„Mal verschwunden“ mit Datum „seit dem letzten Foto“ speichert
// den letzten Tag, an dem es noch da war (healedFrom/fadedFrom). Liegt mehr als EXACT_DAYS dazwischen, ist der
// Tag unbekannt: Dauer zählt nicht, beim Abheilen gilt der Pickel ab healedFrom als nicht mehr beobachtet.
export const EXACT_DAYS = 2;
export const MAX_GAP_BLOCKS = 4; // > 2 Tage ohne Fotoserie vor dem ersten Markieren → Beginn unbekannt
const dd = (a, b) => dayNum(b) - dayNum(a);
export const healExact = (p) => !p.healedFrom || !p.healedDate || dd(p.healedFrom, p.healedDate) <= EXACT_DAYS;
export const fadeExact = (p) => !p.fadedFrom || !p.fadedDate || dd(p.fadedFrom, p.fadedDate) <= EXACT_DAYS;
// Beginn bekannt, wenn höchstens 2 Tage vor der Serie, in der der Pickel zuerst markiert wurde, schon eine
// Fotoserie war (sonst ist er irgendwann in der Lücke entstanden – wie beim Ausgangsstand)
export function onsetKnown(maps) {
  const blocks = [...new Set(maps.map((m) => blockOf(m.date, m.slot)))].sort((a, b) => a - b);
  return (p) => {
    const b = blockOf(p.firstDate, p.firstSlot || 'morgen');
    let prev = null;
    for (const x of blocks) { if (x < b) prev = x; else break; }
    return prev != null && b - prev <= MAX_GAP_BLOCKS;
  };
}

function corr(a, b) {
  const n = a.length; let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

export function healingReport({ pimples, sessions, products, maps, days = [], suggestions = [] }) {
  const out = { rows: [], skipped: [], nPimples: 0, nHealed: 0, meanHeal: null, span: 0 };
  const byId = new Map(products.map((p) => [p.id, p]));
  const lastDate = maps.map((m) => m.date).sort().at(-1);
  if (!lastDate) { out.status = 'wenig'; return out; }
  const L = dayNum(lastDate);
  const start = reviewStart(pimples, suggestions);

  // Pflege je Tag: fürs ganze Gesicht (Menge der Produkte) und punktuell (Stellen je Produkt)
  const faceByDay = new Map(), spotByDay = new Map(), docDay = new Set();
  const spotUsed = new Set();
  for (const s of sessions) {
    const dn = dayNum(s.date), ps = s.products || [];
    if (ps.length || s.water === true) docDay.add(dn);
    for (const e of ps) {
      const pr = byId.get(e.id);
      if (!pr) continue;
      if (isSpotProduct(pr) && !e.whole) {
        spotUsed.add(pr.id);
        if (!spotByDay.has(dn)) spotByDay.set(dn, []);
        spotByDay.get(dn).push({ id: pr.id, spots: e.spots || [] });
      } else { // 3.13.0: Zinksalbe auf dem ganzen Gesicht → auf jedem Pickel
        if (isSpotProduct(pr)) spotUsed.add(pr.id);
        if (!faceByDay.has(dn)) faceByDay.set(dn, new Set());
        faceByDay.get(dn).add(pr.id);
      }
    }
  }
  const rasurDay = new Map();
  for (const d of days) if (d.rasur === true || d.rasur === false) rasurDay.set(dayNum(d.date), d.rasur);

  // Zeilen: je Pickel und Tag
  const rows = [];
  const healedT = [];
  let first = null;
  const known = onsetKnown(maps);
  const eligible = pimples.filter((p) => !p.deleted && isPimple(p) && p.firstDate
    && (start == null || blockOf(p.firstDate, p.firstSlot || 'morgen') > start) && known(p));
  for (const p of eligible) {
    const f0 = dayNum(p.firstDate);
    // abgeheilt irgendwann in einer Lücke → bis zum letzten Tag, an dem er noch da war (ohne Abheilen)
    const healed = !!p.healedDate && healExact(p);
    const T = healed ? dayNum(p.healedDate) - f0 : p.healedDate ? dayNum(p.healedFrom) - f0 : L - f0;
    if (T <= 0) continue; // am selben Tag markiert und abgeheilt bzw. erst heute markiert
    out.nPimples++;
    if (healed) { out.nHealed++; healedT.push(T); }
    if (first == null || f0 < first) first = f0;
    const onMe = (e) => e.spots.some((s) => s.pid === p.id || (!s.pid && Math.hypot(s.u - p.u, s.v - p.v) < SPOT_R));
    for (let k = 1; k <= T; k++) {
      const dn = f0 + k;
      const exp = new Set();
      for (const d of [dn - 1, dn]) {
        for (const id of faceByDay.get(d) || []) exp.add(`p:${id}`);
        for (const e of spotByDay.get(d) || []) if (onMe(e)) exp.add(`p:${e.id}`);
      }
      const r1 = rasurDay.get(dn - 1), r2 = rasurDay.get(dn);
      if (r1 === true || r2 === true) exp.add('rasur');
      rows.push({
        pid: p.id, k, y: healed && k === T ? 1 : 0, exp, big: p.size === 'gross', sizeUnknown: !p.size,
        missing: !docDay.has(dn) && !docDay.has(dn - 1),
        rasurUnknown: r1 == null && r2 == null,
      });
    }
  }
  out.span = first == null ? 0 : L - first;
  out.meanHeal = healedT.length ? healedT.reduce((a, b) => a + b, 0) / healedT.length : null;

  // Faktoren mit Beschriftung
  const label = (id) => {
    if (id === 'rasur') return { label: 'Rasur', kind: 'tag' };
    const pr = byId.get(id.slice(2));
    return { label: pr?.name || 'Produkt', kind: isSpotProduct(pr) ? 'spot' : pr?.type === 'Reinigung' ? 'reinigung' : 'produkt', product: pr || null };
  };
  const ids = new Set();
  for (const r of rows) for (const f of r.exp) ids.add(f);
  // punktuelle Produkte, die noch auf keinen (zählenden) Pickel kamen, trotzdem nennen
  for (const id of spotUsed) ids.add(`p:${id}`);

  const stats = new Map();
  for (const id of ids) {
    const st = { evExp: 0, evNot: 0, pExp: new Set(), pNot: new Set() };
    for (const r of rows) {
      const on = r.exp.has(id);
      if (on) { st.pExp.add(r.pid); if (r.y) st.evExp++; } else { st.pNot.add(r.pid); if (r.y) st.evNot++; }
    }
    stats.set(id, st);
  }

  const elig = [];
  for (const id of ids) {
    const st = stats.get(id), info = label(id);
    const base = { id, ...info, nExp: st.pExp.size, nNot: st.pNot.size };
    if (out.nHealed < HEAL_MIN_TOTAL) {
      out.skipped.push({ ...base, why: `erst ${out.nHealed} von ${HEAL_MIN_TOTAL} abgeheilten Pickeln für den Vergleich` });
      continue;
    }
    if (st.evExp < HEAL_MIN) {
      const why = info.kind === 'spot'
        ? (st.pExp.size ? `erst ${st.evExp} behandelte${st.evExp === 1 ? 'r' : ''} Pickel abgeheilt – gerechnet wird ab ${HEAL_MIN}` : 'noch auf keinen gezählten Pickel aufgetragen')
        : info.kind === 'tag' ? `erst ${st.evExp}× ein Pickel kurz nach einer Rasur abgeheilt – gerechnet wird ab ${HEAL_MIN}`
          : `erst ${st.evExp} Pickel abgeheilt, während es benutzt wurde – gerechnet wird ab ${HEAL_MIN}`;
      out.skipped.push({ ...base, why });
      continue;
    }
    if (st.evNot < HEAL_MIN) {
      const why = info.kind === 'spot' ? 'fast alle Pickel damit behandelt – zum Vergleich fehlen unbehandelte'
        : 'fast immer benutzt, während Pickel abheilten – zum Vergleich fehlen Tage ohne';
      out.skipped.push({ ...base, why });
      continue;
    }
    elig.push({ ...base, members: [id] });
  }
  if (!elig.length) { out.status = out.nHealed < HEAL_MIN_TOTAL ? 'wenig' : 'ok'; return out; }

  // fast immer zusammen benutzt → nicht trennbar, gemeinsam schätzen
  const vec = (members) => rows.map((r) => (members.some((m) => r.exp.has(m)) ? 1 : 0));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < elig.length && !merged; i++) {
      for (let j = i + 1; j < elig.length && !merged; j++) {
        if (corr(vec(elig[i].members), vec(elig[j].members)) >= 0.9) {
          const a = elig[i], b = elig[j];
          elig.splice(j, 1);
          elig[i] = { id: `${a.id}+${b.id}`, members: [...a.members, ...b.members], label: `${a.label} + ${b.label}`, kind: 'gruppe',
            together: true, nExp: Math.max(a.nExp, b.nExp), nNot: Math.min(a.nNot, b.nNot) };
          merged = true;
        }
      }
    }
  }

  // Spalten: Grundrate je Altersstufe, Kennzeichen für fehlende Einträge, Faktoren
  const cols = [], sd = [];
  const add = (fn, s) => { cols.push(fn); sd.push(s); };
  const binOf = (k) => AGE_BINS.findIndex((m) => k <= m);
  for (let b = 0; b < AGE_BINS.length; b++) if (rows.some((r) => binOf(r.k) === b)) add((r) => (binOf(r.k) === b ? 1 : 0), SD_AGE);
  const nMiss = rows.filter((r) => r.missing).length;
  if (nMiss > 0 && nMiss < rows.length) add((r) => (r.missing ? 1 : 0), SD_MISSING);
  const nRu = rows.filter((r) => r.rasurUnknown).length;
  if (elig.some((f) => f.members.includes('rasur')) && nRu > 0 && nRu < rows.length) add((r) => (r.rasurUnknown ? 1 : 0), SD_MISSING);
  // Größe: großer Pickel bzw. Größe unbekannt (ältere Einträge) – nur wenn es vorkommt und nicht immer
  const nBig = rows.filter((r) => r.big).length, nSu = rows.filter((r) => r.sizeUnknown).length;
  if (nBig > 0 && nBig < rows.length) add((r) => (r.big ? 1 : 0), SD_SIZE);
  if (nSu > 0 && nSu < rows.length) add((r) => (r.sizeUnknown ? 1 : 0), SD_SIZE);
  const fIdx = elig.map((f) => { const i = cols.length; add((r) => (f.members.some((m) => r.exp.has(m)) ? 1 : 0), SD_FACTOR); return i; });

  const p = cols.length;
  const blocks = rows.map((r) => ({ x: Float64Array.from(cols.map((fn) => fn(r))), h: 1 }));
  const ivs = rows.map((r, i) => ({ y: r.y, blocks: [i] }));
  const fit = fitBlockPoisson(blocks, ivs, Float64Array.from(sd));
  out.converged = fit.converged;

  const mh = out.meanHeal;
  elig.forEach((f, n) => {
    const i = fIdx[n];
    const b = fit.beta[i], se = Math.sqrt(fit.cov[i * p + i]);
    const hr = Math.exp(b), lo = Math.exp(b - 1.96 * se), hi = Math.exp(b + 1.96 * se);
    const verdict = lo > 1 ? 'schneller' : hi < 1 ? 'langsamer' : lo >= 0.8 && hi <= 1.25 ? 'kaum' : 'unklar';
    const strong = Math.exp(b - 2.576 * se) > 1 || Math.exp(b + 2.576 * se) < 1;
    const sig = verdict === 'schneller' || verdict === 'langsamer';
    // grob in Tage umgerechnet: mittlere Abheildauer × (1 − 1/Faktor); positiv = schneller
    const dd = (x) => (mh == null ? null : mh * (1 - 1 / x));
    out.rows.push({
      id: f.id, label: f.label, kind: f.kind, together: !!f.together, product: f.product || null,
      heal: { hr, lo, hi, verdict, strong, days: dd(hr), dLo: dd(lo), dHi: dd(hi) },
      nExp: f.nExp, nNot: f.nNot,
      status: !sig ? null : f.nExp >= 8 && f.nNot >= 8 && out.span >= 28 && strong ? 'belastbar' : 'Tendenz',
    });
  });
  out.status = 'ok';
  return out;
}
