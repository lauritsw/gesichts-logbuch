// Beginn je Produkt (für „neues Produkt“ und Retinoid-Hinweise).
// 3.9.10: Einordnung des Hautgefühls und Inhaltsstoff-Verdacht entfernt (Hautgefühl wird nicht mehr eingetragen).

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
