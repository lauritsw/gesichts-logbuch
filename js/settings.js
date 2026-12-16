import { kvGet, kvSet } from './db.js';

export const ANGLE_ORDER = ['vorne', 'links', 'rechts', 'unten', 'oben'];

export const ANGLE_LABELS = {
  vorne: 'Vorne',
  links: 'Leicht links',
  rechts: 'Leicht rechts',
  unten: 'Von unten',
  oben: 'Von oben',
};

export const INPUT_LABELS = {
  pflege: 'Pflege',
  wasser: 'Option „Nur mit Wasser gewaschen“',
  zucker: 'Zucker',
  sport: 'Sport',
  rasur: 'Rasur',
};

export const DISTANCE_OPTIONS = {
  nah: { label: 'Nah', size: 0.55 },
  mittel: { label: 'Mittel', size: 0.45 },
  weit: { label: 'Weit', size: 0.37 },
};

export const CAMERA_OPTIONS = {
  vorne: { label: 'Vorne' },
  hinten: { label: 'Hinten' },
};

export const DEFAULT_SETTINGS = {
  angles: { vorne: true, links: true, rechts: true, unten: false, oben: false },
  inputs: { pflege: true, wasser: true, zucker: true, sport: true, rasur: true },
  autoShutter: true,
  showMetrics: false, // 3.9.4: standardmäßig aus (Entwicklermenü)
  distance: 'mittel',
  camera: 'vorne',
  detect: false,       // Version 3: Pickel nach jeder Fotoserie vorschlagen; 3.9.10: aus, bis das Modell besser ist
  detectMarks: true,   // auch Pickelmale vorschlagen (strengere Schwelle)
  detectTiles: true,   // 3.9.1: zusätzlich in 4 Ausschnitten suchen (kleine Pickel)
  backupReminderDays: 7,
};

function merge(base, over) {
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = merge(base[k], over[k]);
    else out[k] = over[k];
  }
  return out;
}

export async function loadSettings() {
  const stored = await kvGet('settings', {});
  // 3.9.4: Messwerte bei der Aufnahme einmalig für alle ausschalten (danach wieder frei wählbar)
  if (!stored.metricsOff394) {
    stored.showMetrics = false;
    stored.metricsOff394 = true;
    await kvSet('settings', stored);
  }
  // 3.9.10: automatische Erkennung einmalig für alle ausschalten (Modell noch zu ungenau; wieder einschaltbar)
  if (!stored.detectOff3910) {
    stored.detect = false;
    stored.detectOff3910 = true;
    await kvSet('settings', stored);
  }
  return merge(DEFAULT_SETTINGS, stored);
}

export async function saveSettings(s) {
  await kvSet('settings', s);
}

export function enabledAngles(s) {
  return ANGLE_ORDER.filter((a) => s.angles[a]);
}
