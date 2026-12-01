// Arten zum Markieren auf der Gesichtskarte: Pickel-Arten und Pickelmale.
// Beschreibungen nach MSD Manual (Acne vulgaris) und AAD (Acne: signs and symptoms).

export const TYPE_SOURCES = [
  { title: 'MSD Manual – Acne Vulgaris', url: 'https://www.msdmanuals.com/professional/dermatologic-disorders/acne-and-related-disorders/acne-vulgaris' },
  { title: 'AAD – Acne: Signs and symptoms', url: 'https://www.aad.org/public/diseases/acne/really-acne/symptoms' },
];

// kind: 'pickel' oder 'mal'; type = gespeicherter Name (wie bisher bei Pickeln)
export const MARK_ITEMS = [
  { key: 'mo', kind: 'pickel', type: 'Mitesser offen', short: 'Mitesser offen', group: 'mitesser',
    text: 'Pfropf aus Talg und Hautschüppchen in einer offenen Pore, mit dunklem Punkt in der Mitte. Etwa 1–3 mm, nicht gerötet.' },
  { key: 'mg', kind: 'pickel', type: 'Mitesser geschlossen', short: 'Mitesser zu', group: 'mitesser',
    text: 'Hautfarbenes oder weißliches Knötchen, 1–3 mm, das man tasten kann. Die Pore ist geschlossen, darum kein dunkler Punkt.' },
  { key: 'pa', kind: 'pickel', type: 'Papel', short: 'Papel', group: 'entzuendet',
    text: 'Gerötete, erhabene Erhebung von 2–5 mm ohne Eiter. Sitzt eher tief und fühlt sich fest an.' },
  { key: 'pu', kind: 'pickel', type: 'Pustel', short: 'Pustel', group: 'entzuendet',
    text: 'Gerötet, 2–5 mm, mit gelblich-weißer Eiterkuppe obendrauf. Sitzt oberflächlicher als eine Papel.' },
  { key: 'kn', kind: 'pickel', type: 'Knoten', short: 'Knoten', group: 'tief',
    text: 'Größer, tiefer und fester als eine Papel, ohne Eiter. Fühlt sich hart an und tut oft weh.' },
  { key: 'zy', kind: 'pickel', type: 'Zyste', short: 'Zyste', group: 'tief',
    text: 'Wie ein Knoten, aber mit Eiter bzw. Flüssigkeit gefüllt – darum weicher.' },
  { key: 'wn', kind: 'pickel', type: 'Weiß nicht', short: 'Pickel ?', group: 'unklar',
    text: 'Pickel, bei dem du die Art nicht weißt. Kann man später noch ändern.' },
  { key: 'mr', kind: 'mal', type: 'Pickelmal', markColor: 'rot', short: 'Mal rot', group: 'mal-rot',
    text: 'Flacher Fleck nach einem Pickel, rosa, rot oder lila. Keine Narbe – verblasst von selbst, das kann aber ein Jahr oder länger dauern.' },
  { key: 'mb', kind: 'mal', type: 'Pickelmal', markColor: 'braun', short: 'Mal braun', group: 'mal-braun',
    text: 'Flacher brauner bis dunkler Fleck nach einem Pickel (Hyperpigmentierung). Keine Narbe – verblasst von selbst, oft erst nach Monaten.' },
];

export const PIMPLE_ITEMS = MARK_ITEMS.filter((x) => x.kind === 'pickel');

export function itemFor(p) {
  if (p?.kind === 'mal') return MARK_ITEMS.find((x) => x.kind === 'mal' && x.markColor === (p.markColor || 'rot'));
  return MARK_ITEMS.find((x) => x.kind === 'pickel' && x.type === p?.type) || MARK_ITEMS.find((x) => x.key === 'wn');
}

// kleine Zeichnung je Art (36 × 36)
export function itemIcon(it, size = 34) {
  const s = size;
  const skin = '#e6b8a2';
  const body = {
    mo: `<circle cx="18" cy="18" r="9" fill="${skin}" stroke="#c99883"/><circle cx="18" cy="18" r="2.6" fill="#2b2420"/>`,
    mg: `<circle cx="18" cy="18" r="8" fill="#f1d9cc" stroke="#d6b3a2"/><circle cx="16" cy="16" r="2.4" fill="#fff" opacity=".9"/>`,
    pa: `<circle cx="18" cy="18" r="10" fill="#d9665a" opacity=".35"/><circle cx="18" cy="18" r="7" fill="#d2554a"/>`,
    pu: `<circle cx="18" cy="18" r="10" fill="#d9665a" opacity=".35"/><circle cx="18" cy="18" r="7" fill="#d2554a"/><circle cx="18" cy="17" r="3.4" fill="#f6e7a8"/>`,
    kn: `<circle cx="18" cy="18" r="14" fill="#b8473e" opacity=".25"/><circle cx="18" cy="18" r="10.5" fill="#b8473e"/>`,
    zy: `<circle cx="18" cy="18" r="14" fill="#b8473e" opacity=".25"/><circle cx="18" cy="18" r="10.5" fill="#b8473e"/><circle cx="18" cy="18" r="5.5" fill="#e9b7a0"/>`,
    wn: `<circle cx="18" cy="18" r="10" fill="#fff" stroke="#888" stroke-width="2"/><text x="18" y="22.5" text-anchor="middle" font-size="13" font-weight="700" fill="#555" font-family="system-ui">?</text>`,
    mr: `<circle cx="18" cy="18" r="10" fill="#e08a86" opacity=".7" stroke="#c0504a" stroke-dasharray="3 2.4" stroke-width="1.6"/>`,
    mb: `<circle cx="18" cy="18" r="10" fill="#9a6a4b" opacity=".7" stroke="#6e4630" stroke-dasharray="3 2.4" stroke-width="1.6"/>`,
  }[it.key] || '';
  return `<svg class="ticon" width="${s}" height="${s}" viewBox="0 0 36 36" aria-hidden="true">${body}</svg>`;
}

// Farbe des Markers auf der Karte; abgeheilte Pickel mit gemessenem Mal in Mal-Farbe
export function markerClass(p) {
  if (p?.kind !== 'mal' && p?.healedDate && ['rot', 'braun', 'rot-braun'].includes(p.markType)) {
    return `mkr g-${p.markType === 'braun' ? 'mal-braun' : 'mal-rot'}`;
  }
  const it = itemFor(p);
  return `mkr g-${it.group}`;
}
