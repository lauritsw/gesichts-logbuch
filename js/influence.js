// Einflussfaktoren auf neue Pickel (3.9)
//
// Idee: Jede Fotoserie (morgens/abends) beendet einen Zeitraum. Gezählt werden die Pickel, die bei
// dieser Serie neu markiert wurden. Was vorher passiert ist (Pflege, Reinigung nur mit Wasser,
// Rasur, Sport, Zucker), wird jedem Block zugeordnet – getrennt nach „direkt danach“ (im Block nach
// der Anwendung) und „1–1½ Tage später“ (in einem der 3 Blöcke davor angewendet).
// Blöcke: „Tag“ = Morgenfoto bis Abendfoto, „Nacht“ = Abendfoto bis Morgenfoto. Das Morgenfoto entsteht
// vor dem Waschen und vor der Rasur, das Abendfoto spät abends – darum gehören Morgenpflege, Rasur,
// Sport und Zucker eines Tages in den Tag-Block (3.9.1: Sport und Zucker standen vorher in der Nacht),
// die Abendpflege in den Nacht-Block.
//
// Modell: Poisson-Regression für alle Faktoren gleichzeitig (so werden Produkte, die am selben
// Abend benutzt wurden, auseinandergehalten, sofern sie auch mal einzeln benutzt wurden), mit
// – Länge des Zeitraums (Stunden) als Belichtungszeit; fehlt eine Fotoserie, umfasst der nächste
//   Zeitraum mehrere Blöcke: erwartete Anzahl = Summe der Blöcke (Summe von Poisson ist Poisson),
// – Tageszeit (Tag/Nacht) und einem glatten Zeittrend (Knick alle 14 Tage), damit allgemeine
//   Besserung/Verschlechterung nicht einem Produkt zugeschrieben wird,
// – Kennzeichen für „nicht eingetragen“ (Missing-Indicator) statt Raten,
// – normalverteilten Vorannahmen auf den Effekten (Schrumpfung zur Null; schützt bei wenigen Daten
//   vor Zufallstreffern bei vielen Faktoren, Gelman et al. 2012),
// – Überdispersion (Pearson) zur Verbreiterung der Bereiche.
// Ergebnis je Faktor: Faktor auf die Pickelrate mit 95-%-Bereich (Laplace-Näherung).

const SLOT_HOUR = { morgen: 8, abend: 22 };
const MAX_GAP_BLOCKS = 4;      // mehr als 2 Tage ohne Fotoserie → neue Strecke
const LAG_BLOCKS = 3;          // „später“: in einem der 3 Blöcke davor angewendet
const SD_FACTOR = 0.7, SD_MISSING = 1, SD_SLOT = 1, SD_TREND = 0.5, SD_INTERCEPT = 10;
const MIN_EXP = 3;             // je Tageszeit mind. 3 Blöcke mit und 3 ohne
export const MIN_INTERVALS = 10;

const isPimple = (p) => !p.deleted && p.kind !== 'mal';
const dayNum = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86400000);
const blockOf = (date, slot) => dayNum(date) * 2 + (slot === 'abend' ? 1 : 0);
const blockDate = (b) => new Date(Math.floor(b / 2) * 86400000).toISOString().slice(0, 10);
const blockSlot = (b) => (b % 2 ? 'abend' : 'morgen');
const fmtD = (s) => { const [, m, d] = s.split('-').map(Number); return `${d}.${m}.`; };
const ZUCKER_V = { wenig: 0, mittel: 0.5, viel: 1 };
const DAY_FACTORS = new Set(['rasur', 'sport', 'zucker']); // gelten für den Tag-Block (Morgen → Abend)

// ---------------------------------------------------------------------------
// Lineare Algebra (kleine Matrizen)
// ---------------------------------------------------------------------------
function cholesky(A, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) { if (s <= 1e-12) s = 1e-12; L[i * n + i] = Math.sqrt(s); } else L[i * n + j] = s / L[j * n + j];
    }
  }
  return L;
}
function cholSolve(L, n, b) {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
}
function cholInverse(L, n) {
  const inv = new Float64Array(n * n), e = new Float64Array(n);
  for (let c = 0; c < n; c++) { e.fill(0); e[c] = 1; const x = cholSolve(L, n, e); for (let r = 0; r < n; r++) inv[r * n + c] = x[r]; }
  return inv;
}

// ---------------------------------------------------------------------------
// Poisson-Modell mit Summen über Blöcke (Fisher-Scoring, MAP mit Normal-Vorannahmen)
// blocks: [{ x: Float64Array(p), h }], intervals: [{ y, blocks: [Index] }], sd: Float64Array(p)
// ---------------------------------------------------------------------------
export function fitBlockPoisson(blocks, intervals, sd, { maxIter = 60 } = {}) {
  const p = sd.length, n = intervals.length;
  const prec = sd.map((s) => 1 / (s * s));
  const beta = new Float64Array(p);
  const Y = intervals.reduce((s, i) => s + i.y, 0);
  const H = intervals.reduce((s, i) => s + i.blocks.reduce((a, j) => a + blocks[j].h, 0), 0);
  beta[0] = Math.log((Y + 0.5) / H);
  let info = null, infoLik = null, converged = false, mu = new Float64Array(n);
  for (let it = 0; it < maxIter; it++) {
    const grad = new Float64Array(p);
    infoLik = new Float64Array(p * p);
    const g = new Float64Array(p);
    for (let i = 0; i < n; i++) {
      g.fill(0);
      let m = 0;
      for (const j of intervals[i].blocks) {
        const b = blocks[j];
        let eta = 0;
        for (let k = 0; k < p; k++) eta += b.x[k] * beta[k];
        const e = b.h * Math.exp(Math.max(-30, Math.min(30, eta)));
        m += e;
        for (let k = 0; k < p; k++) g[k] += e * b.x[k];
      }
      mu[i] = m;
      const r = intervals[i].y / m - 1;
      for (let k = 0; k < p; k++) {
        grad[k] += r * g[k];
        const gk = g[k] / m;
        if (gk === 0) continue;
        for (let l = 0; l <= k; l++) infoLik[k * p + l] += gk * g[l];
      }
    }
    for (let k = 0; k < p; k++) for (let l = 0; l < k; l++) infoLik[l * p + k] = infoLik[k * p + l];
    info = infoLik.slice();
    for (let k = 0; k < p; k++) { info[k * p + k] += prec[k]; grad[k] -= prec[k] * beta[k]; }
    const L = cholesky(info, p);
    const step = cholSolve(L, p, grad);
    let mx = 0;
    for (let k = 0; k < p; k++) mx = Math.max(mx, Math.abs(step[k]));
    const damp = mx > 2 ? 2 / mx : 1;
    for (let k = 0; k < p; k++) beta[k] += damp * step[k];
    if (mx < 1e-7) { converged = true; break; }
  }
  // Kovarianz (Laplace) und Überdispersion
  const L = cholesky(info, p);
  const cov = cholInverse(L, p);
  let edf = 0;
  for (let k = 0; k < p; k++) for (let l = 0; l < p; l++) edf += infoLik[k * p + l] * cov[l * p + k];
  let chi2 = 0;
  for (let i = 0; i < n; i++) chi2 += (intervals[i].y - mu[i]) ** 2 / Math.max(mu[i], 1e-9);
  const dfRes = n - edf;
  const phi = dfRes >= 3 ? Math.min(10, Math.max(1, chi2 / dfRes)) : 1;
  for (let k = 0; k < p * p; k++) cov[k] *= phi;
  return { beta, cov, phi, edf, converged, mu };
}

// Erste Serie, bei der Pickel/Male markiert oder Vorschläge geprüft wurden (Block-Nummer) – oder null
export function reviewStart(pimples, suggestions = []) {
  let b = null;
  const take = (date, slot) => { if (!date) return; const x = blockOf(date, slot || 'morgen'); if (b == null || x < b) b = x; };
  for (const p of pimples) if (!p.deleted) take(p.firstDate, p.firstSlot);
  for (const s of suggestions) if (s.status === 'bestaetigt' || s.status === 'geaendert' || s.status === 'abgelehnt') take(s.date, s.slot);
  return b;
}
export { blockOf };

// ---------------------------------------------------------------------------
// Zeitleiste aufbauen
// ---------------------------------------------------------------------------
export function buildData({ sessions, days, photos, pimples, suggestions = [], products, maps, settings = {} }) {
  const inputs = settings.inputs || {};
  const productsById = new Map(products.map((p) => [p.id, p]));
  const sesBy = new Map(sessions.map((s) => [`${s.date}_${s.slot}`, s]));
  const dayBy = new Map(days.map((d) => [d.date, d]));
  // 3.9.1: Eine Serie gilt nur als geprüft, wenn keine Vorschläge offen sind und keine ungeprüft „überholt“
  // wurden (die spätere Serie fand dieselbe Stelle, bevor diese geprüft war). Vorher stand hier
  // fälschlich s.session statt s.sessionId – offene Vorschläge wurden gar nicht berücksichtigt.
  const openBy = new Set(suggestions.filter((s) => s.status === 'offen' || s.status === 'ueberholt').map((s) => s.sessionId));
  // 3.9.9: Hinweis „zählt erst nach dem Prüfen“ nur für Serien, die man noch prüfen kann („überholt“ ist
  // in einer späteren Serie geprüft worden – diese Serie bleibt unbekannt und wird übersprungen)
  const reviewable = new Set(suggestions.filter((s) => s.status === 'offen').map((s) => s.sessionId));
  // Zeitpunkt jeder Fotoserie (Median der Aufnahmezeiten)
  const takenBy = new Map();
  for (const ph of photos) {
    if (!ph.takenAt) continue;
    if (!takenBy.has(ph.sessionId)) takenBy.set(ph.sessionId, []);
    takenBy.get(ph.sessionId).push(ph.takenAt);
  }
  const timeOf = (b) => {
    const sid = `${blockDate(b)}_${blockSlot(b)}`;
    const t = takenBy.get(sid);
    if (t?.length) { const s = [...t].sort((a, c) => a - c); return s[s.length >> 1] / 3600000; }
    return Math.floor(b / 2) * 24 + SLOT_HOUR[blockSlot(b)]; // Nennzeit – für Abstände genügt das
  };
  // beobachtete Serien: Karte vorhanden, keine offenen Vorschläge
  const obsSet = new Set();
  let pending = 0;
  for (const m of maps) {
    const sid = m.sessionId || `${m.date}_${m.slot}`;
    if (openBy.has(sid)) { if (reviewable.has(sid)) pending++; continue; }
    obsSet.add(blockOf(m.date, m.slot));
  }
  // 3.9.1: Beginn = erste Serie, bei der markiert oder geprüft wurde. Dort werden alle schon vorhandenen
  // Pickel eingetragen – das sind keine neuen. (Vorher zählten sie als neue Pickel des ersten Zeitraums.)
  const startB = reviewStart(pimples, suggestions);
  const obs = [...obsSet].filter((b) => startB == null || b >= startB).sort((a, b) => a - b);
  // neue Pickel je Serie: gezählt bei der nächsten geprüften Serie ab der Markierung (3.9.1: vorher gingen
  // Pickel verloren, die bei einer nicht geprüften Serie markiert wurden)
  const newAt = new Map();
  for (const p of pimples) {
    if (!isPimple(p) || !p.firstDate) continue;
    const b0 = blockOf(p.firstDate, p.firstSlot || 'morgen');
    const b = obs.find((x) => x >= b0);
    if (b == null) continue;
    newAt.set(b, (newAt.get(b) || 0) + 1);
  }
  // Zeiträume (Strecken mit höchstens MAX_GAP_BLOCKS Abstand; die erste Serie einer Strecke ist nur Start)
  const intervalsRaw = [];
  for (let k = 1; k < obs.length; k++) {
    const a = obs[k - 1], b = obs[k];
    if (b - a > MAX_GAP_BLOCKS) continue;
    intervalsRaw.push({ from: a, to: b, y: newAt.get(b) || 0 });
  }
  if (!intervalsRaw.length) return { intervals: [], blocks: [], factors: [], span: 0, pending };
  const first = intervalsRaw[0].from, last = intervalsRaw.at(-1).to;
  // Ereignisse je Block (auch vor dem ersten Zeitraum, für „später“)
  const evAt = new Map(); // Block → { known: bool, items: Map(faktor → Wert), unknown: Set(Gruppe) }
  const used = new Map(); // Faktor → { label, kind }
  const ev = (b) => {
    if (evAt.has(b)) return evAt.get(b);
    const date = blockDate(b), slot = blockSlot(b);
    const s = sesBy.get(`${date}_${slot}`);
    const items = new Map(), unknown = new Set();
    const documented = !!s && ((s.products?.length || 0) > 0 || s.water === true);
    if (inputs.pflege !== false) {
      if (!documented) unknown.add('pflege');
      else {
        for (const e of s.products || []) {
          const pr = productsById.get(e.id);
          if (!pr) continue;
          items.set(`p:${pr.id}`, 1);
          if (!used.has(`p:${pr.id}`)) used.set(`p:${pr.id}`, { label: pr.name, kind: pr.type === 'Reinigung' ? 'reinigung' : 'produkt', product: pr });
        }
      }
    }
    const d = dayBy.get(date) || {};
    if (inputs.rasur !== false && slot === 'morgen') { // Rasur nach dem Morgenfoto → zeigt sich am Abendfoto
      if (d.rasur == null) unknown.add('rasur'); else if (d.rasur === true) items.set('rasur', 1);
      used.set('rasur', { label: 'Rasur', kind: 'tag' });
    }
    if (inputs.sport !== false && slot === 'morgen') {
      if (d.sport == null) unknown.add('sport'); else if (d.sport === true) items.set('sport', 1);
      used.set('sport', { label: 'Sport', kind: 'tag' });
    }
    if (inputs.zucker !== false && slot === 'morgen') {
      if (d.zucker == null) unknown.add('zucker'); else if (ZUCKER_V[d.zucker]) items.set('zucker', ZUCKER_V[d.zucker]);
      used.set('zucker', { label: 'Zucker (wenig → viel)', kind: 'tag' });
    }
    const r = { items, unknown };
    evAt.set(b, r);
    return r;
  };
  for (let b = first - LAG_BLOCKS; b < last; b++) ev(b);
  const groupOf = (f) => (f.startsWith('p:') ? 'pflege' : f);
  // Blöcke im Auswertungsbereich
  const blocks = [];
  const blockIdx = new Map();
  for (const iv of intervalsRaw) {
    iv.blocks = [];
    for (let b = iv.from; b < iv.to; b++) {
      if (!blockIdx.has(b)) {
        const h = Math.max(3, Math.min(30, timeOf(b + 1) - timeOf(b)));
        blockIdx.set(b, blocks.length);
        blocks.push({ b, h, slot: blockSlot(b), date: blockDate(b) });
      }
      iv.blocks.push(blockIdx.get(b));
    }
  }
  // Rohwerte je Faktor: direkt (Block selbst), später (max. der 3 Blöcke davor, nur bekannte)
  const factorIds = [...used.keys()];
  for (const bl of blocks) {
    const e = ev(bl.b);
    bl.unknown = e.unknown;
    bl.direct = new Map(); bl.later = new Map(); bl.laterKnown = new Map();
    for (const f of factorIds) {
      const g = groupOf(f);
      bl.direct.set(f, e.unknown.has(g) ? null : (e.items.get(f) || 0));
      let v = 0, known = 0;
      for (let k = 1; k <= LAG_BLOCKS; k++) {
        const pe = ev(bl.b - k);
        if (pe.unknown.has(g)) continue;
        // Tagesfaktoren gibt es nur im Tag-Block; der Nacht-Block zählt nicht als „bekannt 0“
        if (DAY_FACTORS.has(g) && blockSlot(bl.b - k) !== 'morgen') continue;
        known++;
        v = Math.max(v, pe.items.get(f) || 0);
      }
      bl.later.set(f, known ? v : null);
    }
  }
  const span = Math.floor(last / 2) - Math.floor(first / 2);
  return { intervals: intervalsRaw, blocks, factorIds, used, span, first, last, pending };
}

// ---------------------------------------------------------------------------
// Auswertung
// ---------------------------------------------------------------------------
export function influenceReport(input) {
  const data = buildData(input);
  const { intervals, blocks, factorIds = [], used = new Map(), span } = data;
  const out = { nIntervals: intervals.length, span, rows: [], skipped: [], nNew: intervals.reduce((s, i) => s + i.y, 0), pending: data.pending || 0 };
  if (intervals.length < MIN_INTERVALS) { out.status = 'wenig'; return out; }

  // Eignung: je Tageszeit genug Blöcke mit und ohne (bei Tagesfaktoren die passende Tageszeit)
  const elig = [];
  for (const f of factorIds) {
    const cnt = { morgen: [0, 0], abend: [0, 0] };
    for (const bl of blocks) {
      const v = bl.direct.get(f);
      if (v == null) continue;
      if (DAY_FACTORS.has(f) && bl.slot !== 'morgen') continue;
      cnt[bl.slot][v > 0 ? 0 : 1]++;
    }
    const slotsOk = ['morgen', 'abend'].filter((s) => cnt[s][0] >= MIN_EXP && cnt[s][1] >= MIN_EXP);
    const ok = slotsOk.length > 0;
    const nExp = cnt.morgen[0] + cnt.abend[0], nNot = cnt.morgen[1] + cnt.abend[1];
    const info = used.get(f);
    if (!ok) {
      const rare = nExp < MIN_EXP;
      const why = rare ? `erst ${nExp}× in den ausgewerteten Zeiträumen`
        : `fast immer benutzt – zum Vergleich fehlen ${cnt.abend[0] >= cnt.morgen[0] ? 'Abende' : 'Morgen'} ohne`;
      const short = rare ? `erst ${nExp}× – zu selten` : info.kind === 'tag' ? 'fast jeden Tag' : 'fast immer benutzt';
      out.skipped.push({ id: f, label: info.label, kind: info.kind, why, short, nExp });
      continue;
    }
    elig.push({ id: f, members: [f], label: info.label, kind: info.kind, product: info.product, nExp, nNot, slots: slotsOk });
  }
  // 3.9.6: Produkte, die benutzt wurden, aber in keinem ausgewerteten Zeitraum vorkommen, trotzdem nennen
  // (vorher fehlten sie ganz – z. B. ein Produkt, das erst nach der letzten ausgewerteten Fotoserie dazukam)
  if ((input.settings?.inputs || {}).pflege !== false) {
    const byId = new Map(input.products.map((p) => [p.id, p]));
    const uses = new Map();
    for (const ses of input.sessions) for (const e of ses.products || []) {
      const pr = byId.get(e.id);
      if (!pr || used.has(`p:${pr.id}`)) continue;
      if (!uses.has(pr.id)) uses.set(pr.id, { pr, bs: [] });
      uses.get(pr.id).bs.push(blockOf(ses.date, ses.slot));
    }
    for (const { pr, bs } of uses.values()) {
      const lo = Math.min(...bs), hi = Math.max(...bs);
      const after = lo >= data.last, before = hi < data.first - LAG_BLOCKS;
      const why = after ? `erst ab ${fmtD(blockDate(lo))} benutzt – danach noch keine ausgewertete Fotoserie`
        : before ? 'nur vor Beginn der Auswertung benutzt'
          : 'nur vor Beginn und nach der letzten ausgewerteten Fotoserie benutzt';
      const short = after ? `erst seit ${fmtD(blockDate(lo))}` : before ? 'nur vor Beginn benutzt' : 'außerhalb der Zeiträume';
      out.skipped.push({ id: `p:${pr.id}`, label: pr.name, kind: pr.type === 'Reinigung' ? 'reinigung' : 'produkt', why, short, nExp: 0 });
    }
    // 3.9.9: jedes Produkt der Liste erscheint – auch eins, das noch nie in der Pflege angetippt wurde
    const listed = new Set([...elig.map((f) => f.id), ...out.skipped.map((x) => x.id)]);
    for (const pr of input.products) {
      if (pr.archived || listed.has(`p:${pr.id}`)) continue;
      out.skipped.push({ id: `p:${pr.id}`, label: pr.name, kind: pr.type === 'Reinigung' ? 'reinigung' : 'produkt',
        why: 'noch in keiner Pflege eingetragen', short: 'noch nie eingetragen', nExp: 0 });
    }
  }
  // Produkte zuerst, Rasur/Sport/Zucker danach, sonst alphabetisch
  out.skipped.sort((a, b) => Number(a.kind === 'tag') - Number(b.kind === 'tag') || a.label.localeCompare(b.label, 'de'));
  // Fast immer gemeinsam benutzt → zusammenfassen (sonst nicht trennbar)
  const vec = (fs) => blocks.map((bl) => { let v = 0; for (const f of fs) { const x = bl.direct.get(f); if (x) v = Math.max(v, x); } return v; });
  const corr = (a, b) => {
    const n = a.length; let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
  };
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < elig.length && !merged; i++) {
      for (let j = i + 1; j < elig.length && !merged; j++) {
        if (corr(vec(elig[i].members), vec(elig[j].members)) >= 0.9) {
          const a = elig[i], b = elig[j];
          elig.splice(j, 1);
          elig[i] = { id: `${a.id}+${b.id}`, members: [...a.members, ...b.members], label: `${a.label} + ${b.label}`, kind: 'gruppe',
            together: true, nExp: Math.max(a.nExp, b.nExp), nNot: Math.min(a.nNot, b.nNot), slots: a.slots.filter((x) => b.slots.includes(x)) };
          merged = true;
        }
      }
    }
  }

  // Spalten
  const cols = [], sd = [];
  const add = (name, sdv, fn) => { cols.push({ name, fn }); sd.push(sdv); };
  add('Grundrate', SD_INTERCEPT, () => 1);
  add('Nacht', SD_SLOT, (bl) => (bl.slot === 'abend' ? 1 : 0));
  // Trend: Tage seit Beginn in 14-Tage-Einheiten, Knick alle 14 Tage (zentriert)
  const t0 = Math.floor(data.first / 2);
  const tOf = (bl) => (Math.floor(bl.b / 2) - t0) / 14;
  const tMax = (Math.floor(data.last / 2) - t0) / 14;
  const tMean = tMax / 2;
  if (tMax > 0.5) add('Trend', SD_TREND, (bl) => tOf(bl) - tMean);
  for (let k = 1; k < tMax - 0.5; k++) add(`Trend ab ${k * 14} Tagen`, SD_TREND, (bl) => Math.max(0, tOf(bl) - k));
  // „nicht eingetragen“-Kennzeichen, nur wenn es vorkommt und nicht immer
  for (const g of ['pflege', 'rasur', 'sport', 'zucker']) {
    const n = blocks.filter((bl) => bl.unknown.has(g)).length;
    if (n > 0 && n < blocks.length) add(`${g} unbekannt`, SD_MISSING, (bl) => (bl.unknown.has(g) ? 1 : 0));
  }
  const fCols = [];
  for (const f of elig) {
    const direct = (bl) => { let v = 0; for (const m of f.members) { const x = bl.direct.get(m); if (x) v = Math.max(v, x); } return v; };
    const later = (bl) => { let v = 0; for (const m of f.members) { const x = bl.later.get(m); if (x) v = Math.max(v, x); } return v; };
    // direkt: je Tageszeit eigener Effekt (morgens angewendet → tagsüber, abends → über Nacht)
    const iD = {};
    for (const slot of (f.slots.length ? f.slots : ['morgen', 'abend'])) {
      iD[slot] = cols.length;
      add(`${f.label} direkt ${slot}`, SD_FACTOR, (bl) => (bl.slot === slot ? direct(bl) : 0));
    }
    // „später“ nur, wenn es sich vom „direkt“ unterscheidet und schwankt
    const vD = blocks.map(direct), vL = blocks.map(later);
    const varies = vL.some((x) => x > 0) && vL.some((x) => x === 0);
    let iL = null;
    if (varies && Math.abs(corr(vD, vL)) < 0.9) { iL = cols.length; add(`${f.label} später`, SD_FACTOR, later); }
    fCols.push({ f, iD, iL });
  }
  const p = cols.length;
  const X = blocks.map((bl) => ({ x: Float64Array.from(cols.map((c) => c.fn(bl))), h: bl.h }));
  const ivs = intervals.map((iv) => ({ y: iv.y, blocks: iv.blocks }));
  const fit = fitBlockPoisson(X, ivs, Float64Array.from(sd));
  out.phi = fit.phi; out.converged = fit.converged; out.nParams = p;

  const res = (i) => {
    if (i == null) return null;
    const b = fit.beta[i], se = Math.sqrt(fit.cov[i * p + i]);
    const lo = Math.exp(b - 1.96 * se), hi = Math.exp(b + 1.96 * se), rr = Math.exp(b);
    const verdict = lo > 1 ? 'mehr' : hi < 1 ? 'weniger' : lo >= 0.8 && hi <= 1.25 ? 'kaum' : 'unklar';
    // strengerer Bereich (99 %) für „belastbar“
    const strong = Math.exp(b - 2.576 * se) > 1 || Math.exp(b + 2.576 * se) < 1;
    return { rr, lo, hi, verdict, strong };
  };
  const sig = (x) => x && (x.verdict === 'mehr' || x.verdict === 'weniger');
  const score = (x) => (x ? Math.abs(Math.log(x.rr)) * (sig(x) ? 2 : 1) : 0);
  for (const { f, iD, iL } of fCols) {
    const morgen = res(iD.morgen), abend = res(iD.abend), later = res(iL);
    out.rows.push({
      id: f.id, label: f.label, kind: f.kind, together: !!f.together, product: f.product || null,
      morgen, abend, later, nExp: f.nExp, nNot: f.nNot,
      strength: Math.max(score(morgen), score(abend), score(later)),
      // belastbar: genug Daten über 4 Wochen und auch der strengere 99-%-Bereich schließt „kein Effekt“ aus
      status: ![morgen, abend, later].some(sig) ? null
        : f.nExp >= 8 && f.nNot >= 8 && span >= 28 && [morgen, abend, later].some((x) => sig(x) && x.strong) ? 'belastbar' : 'Tendenz',
    });
  }
  const anySig = (r) => sig(r.morgen) || sig(r.abend) || sig(r.later);
  const allKaum = (r) => [r.morgen, r.abend, r.later].filter(Boolean).every((x) => x.verdict === 'kaum');
  const rank = (r) => (anySig(r) ? 0 : allKaum(r) ? 2 : 1);
  out.rows.sort((a, b) => rank(a) - rank(b) || b.strength - a.strength);
  out.status = 'ok';
  return out;
}
