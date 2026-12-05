// Produktsuche auf dem Gerät: Namensliste aus Open Beauty Facts (data/obf-index.json,
// wöchentlich aktualisiert). Findet Marken, Wortteile („azelain“ → Azelainsäure-Serum),
// kleine Tippfehler („acelain“) und einige deutsch/englische Wirkstoffnamen.
// Enthält Daten von Open Beauty Facts, verfügbar unter der Open Database License (ODbL);
// Produktfotos von Open Beauty Facts unter CC BY-SA 3.0.

const URL_INDEX = new URL('../data/obf-index.json', import.meta.url).href;

let indexP = null;
let idx = null; // { at, n, items: [{ code, name, brand, ing, hay, words, brandN }] }

export function norm(s) {
  return (s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function loadIndex() {
  if (!indexP) {
    indexP = (async () => {
      const { loadShared } = await import('./shared.js');
      const sharedP = loadShared();
      const res = await fetch(URL_INDEX);
      if (!res.ok) throw new Error(`Produktliste nicht verfügbar (${res.status})`);
      const data = await res.json();
      const vocab = new Set();
      const base = data.foto_basis || 'https://images.openbeautyfacts.org/images/products/';
      const items = [];
      // 3.6: gemeinsame Liste zuerst (eigene Einträge mit geprüfter Inhaltsstoffliste)
      const shared = await sharedP;
      for (const x of shared) {
        const hay = norm(`${x.marke || ''} ${x.name}`);
        const words = [...new Set(hay.split(' ').filter(Boolean))];
        for (const w of words) vocab.add(w);
        items.push({ code: x.barcode || '', name: x.name, brand: x.marke || '', shared: x, image: '', words, brandN: norm(x.marke || '') });
      }
      for (const [code, name, brand, ing, img] of data.p) {
        if (!ing) continue; // nur Produkte mit Inhaltsstoffliste
        const hay = norm(`${brand} ${name}`);
        const words = [...new Set(hay.split(' ').filter(Boolean))];
        for (const w of words) vocab.add(w);
        items.push({ code, name, brand, ing: true, image: img ? base + img : '', words, brandN: norm(brand) });
      }
      idx = { at: data.at, n: items.length - shared.length, nShared: shared.length, items, vocab: [...vocab] };
      tokenCache.clear();
      return idx;
    })().catch((e) => { indexP = null; throw e; });
  }
  return indexP;
}

// Ähnliche Begriffe (deutsch ↔ englisch/INCI), damit z. B. „Azelainsäure“ auch „Azelaic Acid“ findet
const SYN = [
  ['azelain', 'azelaic', 'azelaique'],
  ['salicyl', 'salicylic', 'bha'],
  ['hyaluron', 'hyaluronic', 'hyaluronique'],
  ['niacinamid', 'niacinamide'],
  ['retinol', 'retinal', 'retinoid'],
  ['milchsaure', 'lactic'],
  ['glykolsaure', 'glycolic', 'aha'],
  ['vitamin c', 'ascorbic'],
  ['sonnencreme', 'sonnenschutz', 'spf', 'sun', 'solaire'],
  ['feuchtigkeit', 'moisturizing', 'moisturiser', 'moisturizer', 'hydrating', 'hydratant'],
  ['reinigung', 'cleanser', 'cleansing', 'nettoyant'],
  ['peeling', 'exfoliant', 'exfoliating'],
];
function synonyms(t) {
  const out = new Set();
  for (const g of SYN) {
    const hit = g.some((s) => s.startsWith(t) || t.startsWith(s)
      || (t.length >= 5 && s.length >= 5 && within(t.slice(0, s.length), s, 1)));
    if (hit) g.forEach((s) => { if (s !== t) out.add(s); });
  }
  return [...out];
}

// Abstand mit höchstens `max` Änderungen (Levenshtein, früh abbrechen)
function within(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}

// Für ein Suchwort einmal den ganzen Wortschatz durchgehen → Map(Wort → Punkte)
const tokenCache = new Map();
function tokenMatches(t) {
  if (tokenCache.has(t)) return tokenCache.get(t);
  const res = new Map();
  const max = t.length >= 8 ? 2 : 1;
  const syns = synonyms(t).filter((x) => x.length >= 3);
  for (const w of idx.vocab) {
    let sc = 0;
    if (w === t) sc = 3;
    else if (w.startsWith(t)) sc = 2.5;
    else if (t.length >= 3 && w.includes(t)) sc = 2;
    else if (t.length >= 4 && Math.abs(w.length - t.length) <= max && within(t, w, max)) sc = 1.5;        // Tippfehler
    else if (t.length >= 4 && w.length > t.length && within(t, w.slice(0, t.length), max)) sc = 1.5;     // Tippfehler am Wortanfang
    if (!sc) for (const sy of syns) if (w.includes(sy)) { sc = 1.4; break; }                             // ähnliche Begriffe
    if (sc) res.set(w, sc);
  }
  if (tokenCache.size > 200) tokenCache.clear();
  tokenCache.set(t, res);
  return res;
}

// → { items: [...], all: Anzahl, exact: bool } – exact = alle Wörter passen
export function searchIndex(query, limit = 60) {
  if (!idx) return { items: [], all: 0, exact: true };
  const q = norm(query);
  const tokens = q.split(' ').filter((t) => t.length >= 2);
  if (!tokens.length) return { items: [], all: 0, exact: true };
  const maps = tokens.map(tokenMatches);
  const full = [], partial = [];
  for (const it of idx.items) {
    let sum = 0, hit = 0;
    for (const m of maps) {
      let best = 0;
      for (const w of it.words) { const v = m.get(w); if (v > best) best = v; }
      if (best) { sum += best; hit++; }
    }
    if (!hit) continue;
    let score = sum;
    if (it.brandN && (it.brandN === q || q.startsWith(it.brandN + ' ') || it.brandN.startsWith(q))) score += 2;
    if (it.ing) score += 0.3;
    if (it.shared) score += 1;
    score -= Math.min(1, it.name.length / 120);
    (hit === tokens.length ? full : partial).push({ it, score, hit });
  }
  const list = full.length ? full : partial.sort((a, b) => b.hit - a.hit);
  list.sort((a, b) => (b.hit - a.hit) || (b.score - a.score) || a.it.name.localeCompare(b.it.name));
  return { items: list.slice(0, limit).map((x) => x.it), all: list.length, exact: !!full.length };
}

export function indexInfo() { return idx ? { at: idx.at, n: idx.n } : null; }
