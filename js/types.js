// Was man auf der Gesichtskarte markieren kann: Pickel und Pickelmale (rot, braun).
// Beschreibung der Pickelmale nach AAD (Acne: signs and symptoms).

export const TYPE_SOURCES = [
  { title: 'AAD – Acne: Signs and symptoms', url: 'https://www.aad.org/public/diseases/acne/really-acne/symptoms' },
];

// kind: 'pickel' oder 'mal'. Auf Wunsch nur drei Einträge – keine Unterscheidung nach Pickel-Art.
// Ältere Einträge mit Art (Papel, Pustel …) bleiben gespeichert und erscheinen als „Pickel“.
export const MARK_ITEMS = [
  { key: 'pi', kind: 'pickel', type: null, size: 'normal', title: 'Pickel', short: 'Pickel', group: 'pickel',
    text: 'Jeder Pickel, egal welcher Art. Wenn er abgeheilt ist: Markierung antippen und „Abgeheilt“ wählen – mit bleibendem Pickelmal (bleibt markiert, bis „Mal ist verschwunden“ gewählt wird) oder ohne Mal.' },
  // 3.11.0: Größe – große Pickel heilen von sich aus langsamer; so wird z. B. Zinksalbe auf großen Pickeln fair verglichen
  { key: 'pg', kind: 'pickel', type: null, size: 'gross', title: 'Großer Pickel', short: 'Großer Pickel', group: 'pickel',
    text: 'Ein großer Pickel: tief, stark geschwollen oder mit viel Eiter. Die Auswertung vergleicht große Pickel untereinander – große heilen von sich aus langsamer.' },
  { key: 'mr', kind: 'mal', type: 'Pickelmal', markColor: 'rot', title: 'Pickelmal rot', short: 'Pickelmal rot', group: 'mal-rot',
    text: 'Flacher Fleck nach einem Pickel, rosa, rot oder lila. Keine Narbe – verblasst von selbst, das kann aber ein Jahr oder länger dauern.' },
  { key: 'mb', kind: 'mal', type: 'Pickelmal', markColor: 'braun', title: 'Pickelmal braun', short: 'Pickelmal braun', group: 'mal-braun',
    text: 'Flacher brauner bis dunkler Fleck nach einem Pickel. Keine Narbe – verblasst von selbst; je dunkler, desto länger dauert es.' },
];

export const PIMPLE_ITEMS = MARK_ITEMS.filter((x) => x.kind === 'pickel');

// 3.10.0: Produkte, die nur auf einzelne Stellen kommen. In der Pflege werden die Stellen auf der Karte
// angetippt; fürs ganze Gesicht (Einflüsse, „Davor“) zählen sie nicht – sie kommen ja erst auf schon
// vorhandene Pickel.
export const SPOT_TYPES = ['Zinksalbe', 'Pickel-Patch'];
export const isSpotProduct = (p) => SPOT_TYPES.includes(p?.type);

export function itemFor(p) {
  if (p?.kind === 'mal') return MARK_ITEMS.find((x) => x.kind === 'mal' && x.markColor === (p.markColor || 'rot'));
  return MARK_ITEMS.find((x) => x.key === (p?.size === 'gross' ? 'pg' : 'pi'));
}
// 3.11.0: Kreis eines großen (noch aktiven) Pickels etwas größer
export function markerScale(p) {
  return p?.kind !== 'mal' && p?.size === 'gross' && !p?.healedDate ? 1.4 : 1;
}

// kleine Zeichnung je Art (36 × 36)
export function itemIcon(it, size = 34) {
  const s = size;
  const body = {
    pi: `<circle cx="18" cy="18" r="10" fill="#d9665a" opacity=".35"/><circle cx="18" cy="18" r="7" fill="#d2554a"/>`,
    pg: `<circle cx="18" cy="18" r="15" fill="#d9665a" opacity=".35"/><circle cx="18" cy="18" r="10.5" fill="#d2554a"/>`,
    mr: `<circle cx="18" cy="18" r="10" fill="#e08a86" opacity=".7" stroke="#c0504a" stroke-dasharray="3 2.4" stroke-width="1.6"/>`,
    mb: `<circle cx="18" cy="18" r="10" fill="#9a6a4b" opacity=".7" stroke="#6e4630" stroke-dasharray="3 2.4" stroke-width="1.6"/>`,
  }[it.key] || '';
  return `<svg class="ticon" width="${s}" height="${s}" viewBox="0 0 36 36" aria-hidden="true">${body}</svg>`;
}

// Farbe des Markers auf der Karte; abgeheilte Pickel mit gemessenem Mal in Mal-Farbe
export function markerClass(p) {
  if (p?.kind !== 'mal' && p?.healedDate) { // abgeheilter Pickel: Farbe aus der Messung, sonst rot
    return `mkr g-${p.markType === 'braun' ? 'mal-braun' : 'mal-rot'}`;
  }
  const it = itemFor(p);
  return `mkr g-${it.group}`;
}
