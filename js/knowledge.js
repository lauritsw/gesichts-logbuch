// Wirkstoff-Wissen für die Einordnung von Hautgefühl-Einträgen und den
// Inhaltsstoff-Verdacht. Jeder Eintrag mit Quelle.

import { activeGroup } from './inci.js';

export const SOURCES = {
  finacea: { title: 'Drugs.com – Finacea (Azelainsäure) Nebenwirkungen', url: 'https://www.drugs.com/sfx/finacea-side-effects.html' },
  adapalene: { title: 'MedlinePlus – Adapalen', url: 'https://medlineplus.gov/druginfo/meds/a604001.html' },
  fdaAcne: { title: 'FDA – Rezeptfreie Akne-Produkte (Benzoylperoxid, Salicylsäure)', url: 'https://www.fda.gov/drugs/drug-safety-and-availability/fda-drug-safety-communication-fda-warns-rare-serious-hypersensitivity-reactions-certain-over-counter' },
  aadRetinol: { title: 'AAD – Retinoid or retinol?', url: 'https://www.aad.org/public/everyday-care/skin-care-secrets/anti-aging/retinoid-retinol' },
  niacinamide: { title: 'Cleveland Clinic – Niacinamide', url: 'https://health.clevelandclinic.org/niacinamide/' },
  fdaAha: { title: 'FDA – Alpha Hydroxy Acids', url: 'https://www.fda.gov/cosmetics/cosmetic-ingredients/alpha-hydroxy-acids' },
  goossens: { title: 'Goossens 2016 – Cosmetic Contact Allergens (Cosmetics 3:5)', url: 'https://www.mdpi.com/2079-9284/3/1/5' },
  aadHabits: { title: 'AAD – Hautpflege-Gewohnheiten, die Akne verschlimmern', url: 'https://www.aad.org/public/diseases/acne/skin-care/habits-stop' },
  purging: { title: 'Healthline – Skin Purging (medizinisch geprüft)', url: 'https://www.healthline.com/health/beauty-skin-care/skin-purging' },
};

const ALL_ARTS = ['Brennen', 'Stechen/Kribbeln', 'Jucken', 'Spannen', 'Trockenheit/Schuppen', 'Rötung nach dem Auftragen'];

// expected: true = typische Reaktion in der Eingewöhnung → „erwartet“
// weeks: so lange gilt die Eingewöhnung (Infinity = solange leicht/mittel)
const REACTIONS = [
  {
    match: (ing) => ing.name === 'Azelaic Acid', label: 'Azelainsäure', expected: true, weeks: 4,
    arts: ['Brennen', 'Stechen/Kribbeln', 'Jucken', 'Spannen', 'Trockenheit/Schuppen', 'Rötung nach dem Auftragen'],
    text: 'Beim Gel bei bis zu 29 % Brennen, Stechen oder Kribbeln, bei bis zu 19 % Trockenheit, Spannen oder Rötung; legt sich meist bei weiterer Anwendung. Die App rechnet mit 4 Wochen Eingewöhnung.',
    source: 'finacea',
  },
  {
    match: (ing) => ing.name === 'Adapalene', label: 'Adapalen', expected: true, weeks: 4,
    arts: ['Rötung nach dem Auftragen', 'Trockenheit/Schuppen', 'Brennen', 'Stechen/Kribbeln', 'Spannen'],
    text: 'Rötung, Schuppung, Trockenheit, Brennen oder Stechen in den ersten 2–4 Wochen; Akne kann anfangs schlechter werden.',
    source: 'adapalene',
  },
  {
    match: (ing) => activeGroup(ing.name) === 'Retinoid' && ing.name !== 'Adapalene', label: 'Retinoid', expected: true, weeks: 4,
    arts: ['Rötung nach dem Auftragen', 'Trockenheit/Schuppen', 'Brennen', 'Stechen/Kribbeln', 'Spannen'],
    text: 'Reizung ist beim Einstieg möglich; die AAD rät, mit der mildesten Form jeden zweiten Abend zu beginnen und langsam zu steigern. Einen Zeitraum nennt sie nicht – die App nimmt wie bei Adapalen 4 Wochen an.',
    source: 'aadRetinol',
  },
  {
    match: (ing) => ing.name === 'Benzoyl Peroxide' || (ing.name === 'Salicylic Acid' && !ing.minor), label: 'Benzoylperoxid/Salicylsäure', expected: true, weeks: Infinity,
    arts: ['Rötung nach dem Auftragen', 'Brennen', 'Trockenheit/Schuppen', 'Jucken', 'Spannen'],
    text: 'Örtliche Reizung wie Rötung, Brennen, Trockenheit, Jucken, Schälen oder leichte Schwellung an der Auftragestelle steht laut FDA bereits auf dem Beipackzettel.',
    source: 'fdaAcne',
  },
  {
    match: (ing) => ing.name === 'Niacinamide', label: 'Niacinamid', expected: false, weeks: 0,
    arts: ['Brennen', 'Rötung nach dem Auftragen', 'Jucken'],
    text: 'Gilt als gut verträglich; selten leichtes Brennen, Rötung oder Juckreiz. Die meisten Produkte enthalten 5 % oder weniger.',
    source: 'niacinamide',
  },
  {
    match: (ing) => activeGroup(ing.name) === 'Fruchtsäure (AHA)' && !ing.minor, label: 'Fruchtsäure (AHA)', expected: false, weeks: 0,
    arts: ['Brennen', 'Stechen/Kribbeln', 'Jucken', 'Trockenheit/Schuppen', 'Rötung nach dem Auftragen', 'Spannen'],
    text: 'Bei der FDA gemeldete Reaktionen: am häufigsten Brennen, dazu Ausschlag, Schwellung, Schälen und Jucken; Fruchtsäuren machen die Haut außerdem lichtempfindlicher.',
    source: 'fdaAha',
  },
];

// Gewicht als möglicher Auslöser einer Kontaktallergie
export function allergenWeight(ing) {
  const k = ing.key;
  if (k === 'parfum' || ing.tags?.includes('duftstoff')) return { w: 3, why: 'Duftstoffe gehören zu den häufigsten Auslösern von Kontaktallergien durch Kosmetik' };
  if (/isothiazolinone$/.test(k)) return { w: 3, why: 'Isothiazolinone haben eine weltweite Welle von Kontaktallergien ausgelöst' };
  if (/paraben$/.test(k)) return { w: 1, why: 'Parabene lösen nur selten Kontaktallergien aus' };
  if (ing.tags?.includes('konservierer')) return { w: 2, why: 'Formaldehydabspalter sind bekannte, aber seltenere Auslöser' };
  return { w: 0.5, why: '' };
}

function daysBetween(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

// Erste Anwendung je Produkt – nur, wenn sie wirklich ein Anfang ist.
// 3.9.9: Was in den ersten 14 Tagen der Pflege-Einträge auftaucht, wurde sehr wahrscheinlich schon vor
// der App benutzt (neu ist die App, nicht das Produkt). Für solche Produkte ist der Beginn unbekannt:
// kein Eintrag → nicht „neu“, keine „erst seit … Tagen“-Hinweise. Vorher galt jedes Produkt in den ersten
// Tagen als neu.
export const NEW_GRACE_DAYS = 14;
export function firstUse(sessions) {
  const m = new Map();
  let start = null;
  for (const s of sessions) {
    if (!(s.products?.length) && s.water !== true) continue;
    if (!start || s.date < start) start = s.date;
    for (const e of s.products || []) if (!m.has(e.id) || s.date < m.get(e.id)) m.set(e.id, s.date);
  }
  if (start) for (const [id, d] of [...m]) if (daysBetween(start, d) < NEW_GRACE_DAYS) m.delete(id);
  return m;
}

const LEVEL = { leicht: 1, mittel: 2, stark: 3 };

// Ergebnis: { stage: 'erwartet' | 'beobachten', reason, source }
export function classifyFeeling(entry, { productsById, firstUseMap, feelings }) {
  const product = entry.productId ? productsById.get(entry.productId) : null;
  if (!product) return { stage: 'beobachten', reason: 'Kein Produkt zugeordnet – im Blick behalten.' };
  const ings = product.ingredients || [];
  // Beginn unbekannt (schon vor der App benutzt) → keine Aussage über die Eingewöhnung
  const start = firstUseMap.get(product.id) || null;
  const weeks = start ? daysBetween(start, entry.date) / 7 : null;

  // Hält es an oder wird es stärker? (gleiches Produkt, gleiche Art, letzte 7 Tage)
  const similar = feelings
    .filter((f) => f.productId === product.id && f.art === entry.art && f.createdAt <= entry.createdAt && daysBetween(f.date, entry.date) <= 7)
    .sort((a, b) => a.createdAt - b.createdAt);
  const rising = similar.length >= 3 && LEVEL[similar.at(-1).staerke] >= 2 &&
    similar.every((f, i) => i === 0 || LEVEL[f.staerke] >= LEVEL[similar[i - 1].staerke]);

  const hits = [];
  for (const r of REACTIONS) {
    if (!ings.some(r.match)) continue;
    if (!r.arts.includes(entry.art)) continue;
    hits.push(r);
  }
  // Reaktionen ohne Zeitgrenze (z. B. BHA) gelten auch bei unbekanntem Beginn als erwartet
  const expected = hits.find((r) => r.expected && (r.weeks === Infinity || (weeks != null && weeks <= r.weeks)));
  if (expected && entry.staerke !== 'stark' && !rising) {
    return { stage: 'erwartet', reason: `${expected.label}: ${expected.text}`, source: SOURCES[expected.source] };
  }
  if (rising) return { stage: 'beobachten', reason: `Seit ${similar.length} Einträgen gleich stark oder stärker – im Blick behalten.` };
  if (entry.staerke === 'stark') {
    const r = hits[0];
    return { stage: 'beobachten', reason: r ? `Stark – stärker als für ${r.label} typisch.` : 'Stark – im Blick behalten.', source: r ? SOURCES[r.source] : undefined };
  }
  if (weeks != null && expected === undefined && hits.some((r) => r.expected)) {
    const r = hits.find((x) => x.expected);
    return { stage: 'beobachten', reason: `${r.label}: Die Eingewöhnung (${r.weeks} Wochen) ist vorbei, die Reaktion hält aber an.`, source: SOURCES[r.source] };
  }
  if (hits.length) return { stage: 'beobachten', reason: `${hits[0].label}: ${hits[0].text}`, source: SOURCES[hits[0].source] };
  const suspects = ings.map((i) => ({ i, ...allergenWeight(i) })).filter((x) => x.w >= 2).sort((a, b) => b.w - a.w);
  if (suspects.length) {
    return { stage: 'beobachten', reason: `Kein Wirkstoff erklärt das. Enthält ${suspects.slice(0, 2).map((s) => s.i.name).join(' und ')} – ${suspects[0].why}.`, source: SOURCES.goossens };
  }
  return { stage: 'beobachten', reason: 'Kein bekannter Wirkstoff erklärt das – im Blick behalten.' };
}

// Inhaltsstoff-Verdacht nach Projektbeschreibung
export function ingredientSuspicion({ products, sessions, feelings, classified }) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const uses = new Map();
  for (const s of sessions) for (const e of s.products || []) uses.set(e.id, (uses.get(e.id) || 0) + 1);
  const irritatedIds = new Set();
  for (const f of feelings) {
    if (!f.productId) continue;
    if (classified.get(f.id)?.stage === 'erwartet') continue;
    irritatedIds.add(f.productId);
  }
  const irritated = [...irritatedIds].map((id) => byId.get(id)).filter((p) => p && (p.ingredients || []).length);
  const reacted = new Set(feelings.map((f) => f.productId).filter(Boolean));
  const tolerated = products.filter((p) => !reacted.has(p.id) && (uses.get(p.id) || 0) >= 3 && (p.ingredients || []).length);
  if (!irritated.length) return { status: 'none' };
  const sets = irritated.map((p) => new Map(p.ingredients.map((i) => [i.key, i])));
  let keys = [...sets[0].keys()];
  if (sets.length > 1) keys = keys.filter((k) => sets.every((s) => s.has(k)));
  const tolKeys = new Set(tolerated.flatMap((p) => p.ingredients.map((i) => i.key)));
  const candidates = keys
    .filter((k) => !tolKeys.has(k))
    .map((k) => sets[0].get(k))
    .map((i) => ({ ing: i, ...allergenWeight(i) }))
    .sort((a, b) => b.w - a.w);
  return {
    status: candidates.length ? 'suspects' : 'unclear',
    irritated: irritated.map((p) => p.name),
    tolerated: tolerated.map((p) => p.name),
    suspects: candidates.slice(0, 3),
    weak: irritated.length === 1 && tolerated.length === 0,
  };
}
