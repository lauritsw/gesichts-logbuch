// Kleine Hilfsfunktionen

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------- Datum ----------
export function dateStr(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
// Ein Logbuch-Tag geht von 4 Uhr bis 4 Uhr: Bis 4 Uhr nachts zählt noch der Vortag (3.4).
export const DAY_START_HOUR = 4;
export const EVENING_HOUR = 16; // 4–16 Uhr Morgens, 16–4 Uhr Abends
export function todayStr() {
  const d = new Date();
  if (d.getHours() < DAY_START_HOUR) d.setDate(d.getDate() - 1);
  return dateStr(d);
}
export function slotNow() {
  const h = new Date().getHours();
  return h >= DAY_START_HOUR && h < EVENING_HOUR ? 'morgen' : 'abend';
}
export function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); }
export function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
export function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

export function fmtDay(s) {
  const t = todayStr();
  if (s === t) return 'Heute';
  if (s === addDays(t, -1)) return 'Gestern';
  const d = parseDate(s);
  return `${WD_LONG[d.getDay()]}, ${d.getDate()}. ${MON[d.getMonth()]}`;
}
const MON_SHORT = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'];
// Montag der Woche
export function mondayOf(s) { return addDays(s, -((parseDate(s).getDay() + 6) % 7)); }
// „30. Nov. – 6. Dez.“ (mit Jahr, wenn es nicht das aktuelle ist)
export function fmtWeek(monday) {
  const a = parseDate(monday), b = parseDate(addDays(monday, 6));
  const y = b.getFullYear() !== parseDate(todayStr()).getFullYear() ? ` ${b.getFullYear()}` : '';
  const left = a.getMonth() === b.getMonth() ? `${a.getDate()}.` : `${a.getDate()}. ${MON_SHORT[a.getMonth()]}`;
  return `${left} – ${b.getDate()}. ${MON_SHORT[b.getMonth()]}${y}`;
}
export function fmtDayShort(s) {
  const d = parseDate(s);
  return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
}
export function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} Uhr`;
}
export function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function fmtBytes(n) {
  if (!n && n !== 0) return '–';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;
}

// ---------- Toast ----------
let toastTimer = null;
export function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// 3.9.4: Hinweis ausblenden, wenn eine Frage erscheint – sonst liegt er über deren Knöpfen
export function hideToast() {
  clearTimeout(toastTimer);
  document.getElementById('toast')?.classList.remove('show');
}

// ---------- Sheets (Überlagerungen) ----------
const sheetStack = [];

// letzter losgelassener Finger bzw. Mausklick (für den Klick-Schutz in openSheet)
let lastUp = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerup', (e) => { lastUp = { t: performance.now(), x: e.clientX, y: e.clientY }; }, true);
}

export function openSheet(html, { full = false, cls = '', onClose = null } = {}) {
  const root = document.getElementById('sheet-root');
  const wrap = document.createElement('div');
  wrap.className = `sheet-wrap ${full ? 'full' : ''}`;
  wrap.innerHTML = `<div class="sheet-backdrop" data-action="sheet-close"></div><div class="sheet ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(wrap);
  // 3.9.4: Klick-Schutz. Öffnet sich ein Fenster beim Loslassen eines Fingers (z. B. Markierung auf der
  // Karte antippen), schickt der Browser danach noch einen „click“ an dieselbe Stelle – der traf das
  // neue Fenster und wählte dort z. B. „Pickelmal braun“, „Mal ist verschwunden“ oder „Löschen“.
  // Verworfen wird nur dieser eine Klick: kurz nach dem Öffnen und genau dort, wo der Finger losließ.
  const openedAt = performance.now();
  const opener = lastUp && openedAt - lastUp.t < 150 ? lastUp : null;
  if (opener) {
    const shield = (e) => {
      if (performance.now() - openedAt > 700) { wrap.removeEventListener('click', shield, true); return; }
      if (Math.hypot(e.clientX - opener.x, e.clientY - opener.y) < 30) {
        e.stopPropagation(); e.preventDefault();
        wrap.removeEventListener('click', shield, true);
      }
    };
    wrap.addEventListener('click', shield, true);
  }
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => wrap.classList.add('open'));
  const entry = { wrap, onClose };
  sheetStack.push(entry);
  return wrap.querySelector('.sheet');
}

export function closeSheet() {
  const entry = sheetStack.pop();
  if (!entry) return;
  entry.onClose?.();
  entry.wrap.classList.remove('open');
  setTimeout(() => entry.wrap.remove(), 220);
  if (!sheetStack.length) document.body.classList.remove('no-scroll');
}

export function closeAllSheets() { while (sheetStack.length) closeSheet(); }
export function topSheet() { return sheetStack.length ? sheetStack[sheetStack.length - 1].wrap.querySelector('.sheet') : null; }

export function confirmDialog(text, { ok = 'OK', cancel = 'Abbrechen', danger = false } = {}) {
  hideToast();
  return new Promise((resolve) => {
    const el = openSheet(`
      <div class="dialog">
        <p class="dialog-text">${esc(text)}</p>
        <div class="row gap">
          <button class="btn ghost grow" data-dlg="0">${esc(cancel)}</button>
          <button class="btn ${danger ? 'danger' : 'primary'} grow" data-dlg="1">${esc(ok)}</button>
        </div>
      </div>`, { onClose: () => resolve(false) });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-dlg]');
      if (!b) return;
      e.stopPropagation();
      const v = b.dataset.dlg === '1';
      sheetStack[sheetStack.length - 1].onClose = null;
      closeSheet();
      resolve(v);
    });
  });
}

// 3.9.4: Auswahl mit mehreren Antworten; Schließen ohne Auswahl → null
export function choiceDialog(text, choices) {
  hideToast();
  return new Promise((resolve) => {
    const el = openSheet(`
      <div class="dialog">
        <p class="dialog-text">${esc(text)}</p>
        <div class="stack">${choices.map((c) => `<button class="btn ${c.primary ? 'primary' : ''} block" data-dlg="${esc(c.key)}">${esc(c.label)}</button>`).join('')}
          <button class="btn ghost block" data-dlg="">Abbrechen</button>
        </div>
      </div>`, { onClose: () => resolve(null) });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-dlg]');
      if (!b) return;
      e.stopPropagation();
      sheetStack[sheetStack.length - 1].onClose = null;
      closeSheet();
      resolve(b.dataset.dlg || null);
    });
  });
}

// ---------- Bilder ----------
// Vorschaubild erzeugen und Helligkeit der Bildmitte messen (0–255)
export async function makeThumb(blob, maxSide = 480) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const x0 = Math.round(c.width * 0.25), y0 = Math.round(c.height * 0.25);
    const d = ctx.getImageData(x0, y0, Math.max(1, Math.round(c.width * 0.5)), Math.max(1, Math.round(c.height * 0.5))).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const brightness = sum / (d.length / 4);
    const thumb = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return { thumb, width: w, height: h, brightness };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Objekt-URLs für Vorschaubilder sammeln und nach dem nächsten Rendern freigeben
let liveUrls = [];
export function blobUrl(blob) {
  if (!blob) return '';
  const u = URL.createObjectURL(blob);
  liveUrls.push(u);
  return u;
}
export function swapUrlGeneration() {
  const old = liveUrls;
  liveUrls = [];
  return () => { for (const u of old) URL.revokeObjectURL(u); };
}

export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function median(arr) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---------- Speicher freigeben, wenn die App in den Hintergrund geht (3.6) ----------
// iOS beendet Web-Apps im Hintergrund eher, je mehr Speicher sie belegen. Module melden hier,
// was sie gefahrlos wegwerfen können (Bildpuffer, Modelle) – nur wenn gerade nichts läuft.
const trimHooks = [];
export function onTrim(fn) { trimHooks.push(fn); }
export function trimMemory() {
  for (const f of trimHooks) { try { f(); } catch (e) { console.warn('trim', e); } }
}

// ---------- Text kopieren (3.6) ----------
// Zuerst in die Zwischenablage; klappt das nicht, Text zum Markieren und Teilen anzeigen.
export async function copyText(text, { done = 'Kopiert', title = 'Text' } = {}) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
    return true;
  } catch {}
  const el = openSheet(`
    <div class="sheet-head"><span style="width:70px"></span><h2>${esc(title)}</h2><button class="linkbtn" data-ct="close">Fertig</button></div>
    <p class="small muted">Kopieren ging nicht automatisch. Text antippen → „Alles auswählen“ → „Kopieren“, oder teilen.</p>
    <textarea class="input" readonly style="min-height:240px;font-size:13px">${esc(text)}</textarea>
    ${navigator.share ? '<button class="btn primary block" data-ct="share" style="margin-top:10px">Teilen …</button>' : ''}`, { full: true });
  const ta = el.querySelector('textarea');
  ta.addEventListener('focus', () => ta.select());
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ct]');
    if (!b) return;
    if (b.dataset.ct === 'close') closeSheet();
    if (b.dataset.ct === 'share') { try { await navigator.share({ text }); } catch {} }
  });
  return false;
}

// 3.7: Hintergrundarbeit (Karten, Erkennung) wartet, solange die Aufnahme offen ist –
// Kamera und große Bildberechnungen gleichzeitig standen im Verdacht, die App einfrieren zu lassen.
export async function captureIdle() {
  while (typeof document !== 'undefined' && document.querySelector('.cam')) await new Promise((r) => setTimeout(r, 500));
}

// 3.8: Lange Berechnungen (Gesichtskarte, Ausrichtung) in kleine Stücke teilen, damit die App
// dazwischen auf Antippen reagiert. Protokoll 10.12.: 6,9 s keine Reaktion während eine Karte entstand.
export function makeYielder(budgetMs = 25) {
  let last = performance.now();
  return {
    due: () => performance.now() - last > budgetMs,
    pause: () => new Promise((r) => setTimeout(() => { last = performance.now(); r(); }, 0)),
  };
}
