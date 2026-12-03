// Fehlerprotokoll (3.4.2): die letzten Ereignisse von Kamera und Gesichtskarte, damit sich
// Probleme auf dem iPhone nachvollziehen lassen. Bleibt nur auf dem Gerät; in den
// Einstellungen ansehen, kopieren oder leeren.
import { kvGet, kvSet } from './db.js';

const KEY = 'diagLog', MAX = 120;
let chain = Promise.resolve();

export function errText(e) {
  if (!e) return 'unbekannter Fehler';
  if (typeof e === 'string') return e;
  const name = e.name && e.name !== 'Error' ? `${e.name}: ` : '';
  return `${name}${e.message || String(e)}`.slice(0, 300);
}

// kind: 'kamera' | 'foto' | 'karte' | 'erkennung' …
export function log(kind, msg) {
  const e = { t: Date.now(), kind, msg: String(msg).slice(0, 400) };
  chain = chain.then(async () => {
    const list = (await kvGet(KEY)) || [];
    list.push(e);
    await kvSet(KEY, list.slice(-MAX));
  }).catch(() => {});
  return chain;
}

export async function entries() { await chain; return (await kvGet(KEY)) || []; }
export async function clear() { await chain; await kvSet(KEY, []); }
