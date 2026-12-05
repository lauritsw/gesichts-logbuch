// Gemeinsame Produktliste (3.6): data/produkte.json im Repo – selbst eingetragene Produkte mit
// Barcode und Inhaltsstoffen. Kein fremder Anbieter: neue Einträge kommen über
// „Für gemeinsame Liste kopieren“ → an Claude schicken → neue App-Version.

import { parseIngredients, keyOf } from './inci.js';

const URL_SHARED = new URL('../data/produkte.json', import.meta.url).href;
export const SHARED_SOURCE = 'Gemeinsame Liste';

let listP = null;
export function loadShared() {
  if (!listP) {
    listP = fetch(URL_SHARED)
      .then((r) => (r.ok ? r.json() : { produkte: [] }))
      .then((d) => (d.produkte || []).filter((x) => x && x.name))
      .catch((e) => { console.warn('Gemeinsame Liste', e); listP = null; return []; });
  }
  return listP;
}

const normName = (s) => (s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

// Eintrag der Liste → Felder für den Produkt-Editor
export function toDraft(x) {
  const text = x.inhaltsstoffe || '';
  const conc = {};
  if (x.konzentrationen) {
    const list = parseIngredients(text);
    for (const [n, v] of Object.entries(x.konzentrationen)) {
      const k = keyOf(n);
      const hit = list.find((i) => i.key === k || keyOf(i.name) === k);
      if (hit) conc[hit.key] = String(v).replace('.', ',');
    }
  }
  return {
    name: x.name, brand: x.marke || '', barcode: x.barcode || '', type: x.art || '',
    ingredientsText: text, concentrations: conc, source: SHARED_SOURCE,
  };
}

export async function sharedByBarcode(code) {
  if (!code) return null;
  return (await loadShared()).find((x) => x.barcode === code) || null;
}

// Passt ein Produkt (Barcode oder gleicher Name + Marke) zu einem Eintrag der Liste?
export async function sharedMatch(p) {
  const list = await loadShared();
  if (p.barcode) {
    const b = list.find((x) => x.barcode === p.barcode);
    if (b) return b;
  }
  const n = normName(p.name);
  if (!n) return null;
  return list.find((x) => normName(x.name) === n && (!p.brand || !x.marke || normName(x.marke) === normName(p.brand))) || null;
}

// Produkt → Eintrag im Format der Liste (ohne Fotos, ohne Nutzungsdaten)
export function toShared(p) {
  const out = { name: p.name || '', marke: p.brand || '' };
  if (p.barcode) out.barcode = p.barcode;
  if (p.type) out.art = p.type;
  out.inhaltsstoffe = (p.ingredientsText || '').trim();
  const conc = {};
  const list = parseIngredients(out.inhaltsstoffe);
  for (const [k, v] of Object.entries(p.concentrations || {})) {
    if (!String(v).trim()) continue;
    const ing = list.find((i) => i.key === k);
    conc[ing ? ing.name : k] = String(v).trim();
  }
  if (Object.keys(conc).length) out.konzentrationen = conc;
  if (p.source && p.source !== 'manuell') out.quelle = p.source;
  return out;
}

export function sharedText(products, version) {
  return JSON.stringify({ app: 'Skincare', version, art: 'Produkte für die gemeinsame Liste', produkte: products.map(toShared) }, null, 2);
}

export function sameAsShared(p, x) {
  return !!x && normName(x.name) === normName(p.name) && (x.inhaltsstoffe || '').trim() === (p.ingredientsText || '').trim()
    && (x.barcode || '') === (p.barcode || '');
}
