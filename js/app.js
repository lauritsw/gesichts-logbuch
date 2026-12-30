// Gesichts-Logbuch („Skincare“) – Version 2
// Version 1: Logbuch (Fotos, Pflege, Zucker, Sport, Rasur), Produkte mit Barcode,
// Live-Text-Inhaltsstoffe, Favoriten, Schalter, App-Modus, Backup.
// Version 2: Gesichtskarte, Rötung (Grundton, gereizte Haut, Flächen), Pickel antippen,
// Pickelmale, Auswertung mit Tendenz/belastbar. 3.9.10: Hautgefühl entfernt (Einträge bleiben gespeichert).

import * as db from './db.js';
import {
  esc, uid, todayStr, slotNow, addDays, mondayOf, fmtWeek, daysBetween, fmtDay, fmtDayShort, fmtDateTime, fmtTime, fmtBytes,
  toast, openSheet, closeSheet, confirmDialog, choiceDialog, makeThumb, blobUrl, swapUrlGeneration, isStandalone, median,
  copyText, trimMemory,
} from './util.js';
import { parseIngredients, TAG_LABELS, INCI_VERSION, activeGroup } from './inci.js';
import {
  ANGLE_ORDER, ANGLE_LABELS, INPUT_LABELS, DISTANCE_OPTIONS, CAMERA_OPTIONS,
  loadSettings, saveSettings, enabledAngles,
} from './settings.js';
import { buildBackup, shareOrDownload, restoreBackup } from './backup.js';
import { APP_VERSION, CHANGES } from './version.js';
import { firstUse } from './knowledge.js';
import { MAP_VERSION, ZONE_LABELS, GRID } from './facemap.js';
import { MARK_ITEMS, itemFor, itemIcon, markerClass, markerScale, SPOT_TYPES, isSpotProduct } from './types.js';

const state = {
  tab: 'heute',
  date: todayStr(),
  slot: 'morgen',
  autoDate: true,
  autoSlot: true,
  settings: null,
  swReg: null,
  applyingUpdate: false,
  updateFound: false,
  pendingBackup: null,
  histLimit: 30,
  anTab: 'pickel', // 3.9.2: Bereich der Auswertung
  persisted: null,
};

const view = document.getElementById('view');
const actions = {};
const changes = {};
const inputs = {};
const VIEWS = {};

const SLOT_LABEL = { morgen: 'Morgens', abend: 'Abends' };
const SLOT_HINT = {
  morgen: 'Direkt nach dem Aufstehen – vor dem Waschen und vor der Rasur.',
  abend: 'Direkt nach dem Waschen – vor dem Eincremen, ohne Wartezeit.',
};
const PRODUCT_TYPES = ['Reinigung', 'Toner', 'Serum', 'Creme', 'Sonnenschutz', ...SPOT_TYPES, 'Sonstiges'];
const ZUCKER = ['wenig', 'mittel', 'viel'];

const sid = (date, slot) => `${date}_${slot}`;

// Kamerafotos, die nicht als JPEG kommen (z. B. PNG), platzsparend umwandeln
async function toJpeg(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return await new Promise((r) => c.toBlob((b) => r(b || blob), 'image/jpeg', 0.95));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function autoSlotNow() { return slotNow(); } // 4–16 Uhr Morgens, 16–4 Uhr Abends (des Vortags)

// ---------------------------------------------------------------------------
// Daten
// ---------------------------------------------------------------------------
async function getSession(date, slot) {
  return (await db.get('sessions', sid(date, slot))) || { id: sid(date, slot), date, slot, products: [] };
}
async function saveSession(s) {
  s.createdAt = s.createdAt || Date.now();
  s.updatedAt = Date.now();
  await db.put('sessions', s);
}
async function getDay(date) {
  return (await db.get('days', date)) || { date };
}
async function saveDay(d) {
  d.updatedAt = Date.now();
  await db.put('days', d);
}
function countUsage(sessions) {
  const m = new Map();
  for (const s of sessions) for (const e of s.products || []) m.set(e.id, (m.get(e.id) || 0) + 1);
  return m;
}
function sortProducts(list, counts) {
  return [...list].sort((a, b) =>
    (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) ||
    (counts.get(b.id) || 0) - (counts.get(a.id) || 0) ||
    (a.name || '').localeCompare(b.name || '', 'de'));
}
function previousSlotSession(sessions, date, slot) {
  return sessions
    .filter((s) => s.slot === slot && s.date < date && s.products?.length)
    .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function boot() {
  try {
    await db.openDB();
  } catch (e) {
    view.innerHTML = `<div class="banner warm"><strong>Speicher nicht verfügbar</strong>${esc(e.message || e)}</div>`;
    return;
  }
  state.settings = await loadSettings();
  state.slot = autoSlotNow();
  restoreUi();
  checkLastSession();
  const hadData = !!(await db.kvGet('firstUse'));
  if (!hadData) await db.kvSet('firstUse', Date.now());
  registerSW();
  requestPersistence();
  bindEvents();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { onHidden(); return; }
    let changed = false;
    if (state.autoDate && state.date !== todayStr()) { state.date = todayStr(); changed = true; }
    if (state.autoSlot && state.slot !== autoSlotNow()) { state.slot = autoSlotNow(); changed = true; }
    if (changed && state.tab === 'heute' && !document.querySelector('.sheet-wrap, .cam, .viewer')) render();
    state.swReg?.update().catch(() => {});
    setTimeout(() => kickBackgroundMaps().catch(() => {}), 3000);
  });
  await reparseProducts().catch((e) => console.warn('Produkte neu einordnen', e));
  render();
  setTimeout(() => kickBackgroundMaps().catch(() => {}), 3000);
  afterStart(hadData).catch((e) => console.warn(e));
}

// ---------------------------------------------------------------------------
// 3.6: Zustand über einen Neustart retten (iOS beendet Web-Apps im Hintergrund)
// ---------------------------------------------------------------------------
const UI_KEY = 'gl-ui';
const DRAFT_KEY = 'gl-produkt-entwurf';
function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function saveUi() {
  lsSet(UI_KEY, { tab: state.tab, anTab: state.anTab, date: state.date, slot: state.slot, autoDate: state.autoDate, autoSlot: state.autoSlot, at: Date.now() });
}
function restoreUi() {
  const u = lsGet(UI_KEY);
  if (!u || !(Date.now() - u.at < 30 * 60000)) return; // nur wenn die App gerade erst weg war
  if (VIEWS[u.tab]) state.tab = u.tab;
  if (u.anTab) state.anTab = AN_TABS_OLD[u.anTab] || u.anTab;
  if (u.autoDate === false && u.date) { state.date = u.date; state.autoDate = false; }
  if (u.autoSlot === false && u.slot) { state.slot = u.slot; state.autoSlot = false; }
}
let draftHook = null; // offener Produkt-Editor: Entwurf sofort sichern
// 3.7: Hängt die App, lässt sich das von innen nicht melden. Darum schreibt sie jede Sekunde,
// was gerade offen ist. Endet eine Sitzung im Vordergrund (ohne „ausgeblendet“), war sie
// vermutlich eingefroren und wurde beendet → beim nächsten Start ins Protokoll.
// Außerdem: Lücken im Sekundentakt = die App hat so lange nicht reagiert.
const ALIVE_KEY = 'gl-lebt';
function aliveInfo(extra = {}) {
  return {
    t: Date.now(), v: APP_VERSION, tab: state.tab,
    cam: !!document.querySelector('.cam'), sheet: !!document.querySelector('.sheet-wrap'),
    edit: !!document.querySelector('.mapedit'), maps: MAP_PENDING.size, ...extra,
  };
}
function busyText(a) {
  const TABS = { heute: 'Heute', verlauf: 'Verlauf', produkte: 'Produkte', auswertung: 'Auswertung', einstellungen: 'Einstellungen' };
  return [`Ansicht ${TABS[a.tab] || a.tab}`, a.cam && 'Aufnahme offen', a.edit && 'Karten-Editor offen', a.sheet && 'Fenster offen',
    a.maps && 'Karte wurde berechnet'].filter(Boolean).join(', ');
}
function checkLastSession() {
  const a = lsGet(ALIVE_KEY);
  if (a && !a.hidden && Date.now() - a.t < 12 * 3600000) {
    const when = new Date(a.t).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    import('./diag.js').then((d) => d.log('app', `Letzte Sitzung endete im Vordergrund – vermutlich hängen geblieben (zuletzt ${when}, ${a.v}: ${busyText(a)})`)).catch(() => {});
  }
  lsSet(ALIVE_KEY, aliveInfo());
  let last = Date.now(), visibleSince = Date.now();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) visibleSince = Date.now(); });
  window.addEventListener('pagehide', () => lsSet(ALIVE_KEY, aliveInfo({ hidden: true })));
  setInterval(() => {
    const now = Date.now();
    const gap = now - last;
    last = now;
    if (document.hidden) return;
    if (gap > 3000 && now - visibleSince > gap + 500) {
      const a = aliveInfo();
      import('./diag.js').then((d) => d.log('app', `App hat ${String(Math.round(gap / 100) / 10).replace('.', ',')} s nicht reagiert (${busyText(a)})`)).catch(() => {});
    }
    lsSet(ALIVE_KEY, aliveInfo());
  }, 1000);
}

function onHidden() {
  lsSet(ALIVE_KEY, aliveInfo({ hidden: true }));
  saveUi();
  try { draftHook?.(); } catch {}
  if (!state.applyingUpdate) trimMemory();
}
function restoreProductDraft() {
  const d = lsGet(DRAFT_KEY);
  if (!d) return;
  if (!(Date.now() - d.at < 3 * 86400000) || !d.prod) { lsSet(DRAFT_KEY, null); return; }
  if (state.tab !== 'produkte') { state.tab = 'produkte'; render({ keepScroll: false }); }
  openProductEditor({ ...d.prod, ...d.fields }, { notice: { text: 'Entwurf wiederhergestellt – die App wurde zwischendurch neu geladen.' } });
}

// Nach einem Update einmal zeigen, was neu ist (nicht bei der Erstinstallation)
function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
function changesSince(from) {
  return CHANGES.filter((c) => cmpVer(c.v, from) > 0 && cmpVer(c.v, APP_VERSION) <= 0);
}
function openChanges(list, { title = 'Update geladen', onClose = null } = {}) {
  openSheet(`
    <div class="sheet-head"><h2>${esc(title)}</h2></div>
    <p class="hint">Skincare ist jetzt auf Version ${APP_VERSION}. Fotos und Einträge sind unverändert.</p>
    ${list.map((c) => `<h3>Neu in ${esc(c.v)}</h3><ul class="changes">${c.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}
    <button class="btn primary block" data-action="sheet-close" style="margin-top:14px">Alles klar</button>`, { onClose });
}
async function afterStart(hadData) {
  const seen = await db.kvGet('seenVersion');
  if (seen !== APP_VERSION) await db.kvSet('seenVersion', APP_VERSION);
  const list = seen === APP_VERSION || (!seen && !hadData) ? [] : changesSince(seen || '3.5.0');
  if (list.length) openChanges(list, { onClose: () => setTimeout(restoreProductDraft, 250) });
  else restoreProductDraft();
}

// Gespeicherte Produkte neu einordnen, wenn die Wirkstoff-Erkennung erweitert wurde
async function reparseProducts() {
  if ((await db.kvGet('inciVersion')) === INCI_VERSION) return;
  for (const p of await db.getAll('products')) {
    if (!p.ingredientsText) continue;
    const list = parseIngredients(p.ingredientsText, p.concentrations || {}, { type: p.type, name: p.name });
    await db.put('products', { ...p, ingredients: list.map(({ raw, name, key, tags, group, minor }) => ({ raw, name, key, tags, group, ...(minor ? { minor } : {}) })) });
  }
  await db.kvSet('inciVersion', INCI_VERSION);
}

// ---------------------------------------------------------------------------
// 3.8: Updates sofort übernehmen. Findet die App beim Start (oder beim Zurückkehren) eine neue
// Version, sperrt sie die Bedienung mit „Update wird geladen …“, lädt die Dateien und startet neu.
// Danach zeigt sie einmal, was neu ist. (3.6–3.7 warteten, bis gerade nichts offen war.)
// ---------------------------------------------------------------------------
function showUpdating() {
  if (document.querySelector('.updating')) return;
  const el = document.createElement('div');
  el.className = 'updating';
  el.innerHTML = '<div class="up-box"><div class="spinner big"></div><p>Update wird geladen …</p></div>';
  document.body.appendChild(el);
}
function hideUpdating() { document.querySelector('.updating')?.remove(); }
function applyUpdate(w) {
  if (state.applyingUpdate) return;
  saveUi();
  try { draftHook?.(); } catch {}
  lsSet(ALIVE_KEY, aliveInfo({ hidden: true }));
  state.applyingUpdate = true;
  w.postMessage('SKIP_WAITING');
  setTimeout(() => location.reload(), 3000);
}
function takeUpdate(w) {
  if (!w || !navigator.serviceWorker.controller) return; // Erstinstallation: nichts zu tun
  // Während einer Aufnahme nicht unterbrechen – danach sofort
  if (document.querySelector('.cam')) { setTimeout(() => takeUpdate(w), 1000); return; }
  state.updateFound = true;
  showUpdating();
  if (w.state === 'installed') { applyUpdate(w); return; }
  w.addEventListener('statechange', () => {
    if (w.state === 'installed') applyUpdate(w);
    else if (w.state === 'redundant' && !state.applyingUpdate) { state.updateFound = false; hideUpdating(); }
  });
  // Notbremse: lädt das Update nicht, nach 90 s ohne Update weiterarbeiten
  setTimeout(() => { if (!state.applyingUpdate) { state.updateFound = false; hideUpdating(); } }, 90000);
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    state.swReg = reg;
    if (reg.waiting) takeUpdate(reg.waiting);
    else if (reg.installing) takeUpdate(reg.installing);
    reg.addEventListener('updatefound', () => takeUpdate(reg.installing));
    reg.update().catch(() => {}); // gleich beim Start nach einer neuen Version sehen
  }).catch((e) => console.warn('Service Worker:', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (state.applyingUpdate) location.reload();
  });
}

async function requestPersistence() {
  if (!navigator.storage?.persisted) return;
  try {
    state.persisted = await navigator.storage.persisted();
    if (!state.persisted && isStandalone() && navigator.storage.persist) {
      state.persisted = await navigator.storage.persist();
    }
  } catch {}
}

function bindEvents() {
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const fn = actions[el.dataset.action];
    if (!fn) return;
    e.preventDefault();
    try { await fn(el, e); } catch (err) { console.error(err); toast('Fehler: ' + (err.message || err), 4000); }
  });
  document.addEventListener('change', async (e) => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    const fn = changes[el.dataset.change];
    if (!fn) return;
    try { await fn(el, e); } catch (err) { console.error(err); toast('Fehler: ' + (err.message || err), 4000); }
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (el && inputs[el.dataset.input]) inputs[el.dataset.input](el, e);
  });
}

// ---------------------------------------------------------------------------
// Rendern
// ---------------------------------------------------------------------------
let renderSeq = 0;
async function render({ keepScroll = true } = {}) {
  const seq = ++renderSeq;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === state.tab));
  const revokeOld = swapUrlGeneration();
  let html;
  try {
    html = await VIEWS[state.tab]();
  } catch (e) {
    console.error(e);
    html = `<div class="banner warm"><strong>Fehler beim Anzeigen</strong>${esc(e.message || e)}</div>`;
  }
  if (seq !== renderSeq) return;
  saveUi();
  const y = window.scrollY;
  const prevWeeks = weeksPosition();
  view.innerHTML = html;
  setupWeeks(prevWeeks);
  window.scrollTo(0, keepScroll ? y : 0);
  setTimeout(revokeOld, 1000);
}

actions.tab = (el) => {
  const t = el.dataset.tab;
  if (t === state.tab && !(t === 'einstellungen' && state.devMenu)) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  state.devMenu = false; // Tab-Leiste führt immer zur Hauptseite
  state.tab = t;
  render({ keepScroll: false });
};
actions['sheet-close'] = () => closeSheet();

// ---------------------------------------------------------------------------
// Banner
// ---------------------------------------------------------------------------
async function bannersHtml({ backup = true } = {}) {
  let h = '';
  // 3.7.1: kein „Update bereit“-Balken mehr – Updates werden übernommen, sobald es passt
  if (!isStandalone() && !(await db.kvGet('dismissInstall'))) {
    h += `<div class="banner warm"><strong>Erst als App installieren</strong>
      <ol>
        <li>Diese Seite in Safari öffnen</li>
        <li>Teilen-Symbol → „Zum Home-Bildschirm“</li>
        <li>„Als Web-App öffnen“ anlassen → „Hinzufügen“</li>
      </ol>
      <div class="small" style="margin-top:8px">Danach nur noch über das Icon öffnen. Was du hier im Browser einträgst, erscheint nicht in der App, und Safari kann es nach 7 Tagen ohne Nutzung löschen.</div>
      <button class="btn ghost small" data-action="dismiss-install">Trotzdem im Browser nutzen</button></div>`;
  }
  // 3.7.1: keine Backup-Erinnerung mehr (Wunsch Laurits) – Backup gibt es in den Einstellungen
  return h;
}

actions['dismiss-install'] = async () => { await db.kvSet('dismissInstall', true); render(); };
actions['show-changes'] = () => openChanges(CHANGES.slice(0, 3), { title: 'Neuerungen' });

// ---------------------------------------------------------------------------
// HEUTE
// ---------------------------------------------------------------------------
VIEWS.heute = async () => {
  const { date, slot, settings } = state;
  const today = todayStr();
  const angles = enabledAngles(settings);
  const [session, day, photos, products, sessions] = await Promise.all([
    getSession(date, slot), getDay(date), db.getAllByIndex('photos', 'session', sid(date, slot)),
    db.getAll('products'), db.getAll('sessions'),
  ]);
  const counts = countUsage(sessions);
  const prodById = new Map(products.map((p) => [p.id, p]));
  const active = sortProducts(products.filter((p) => !p.archived), counts);
  const prev = previousSlotSession(sessions, date, slot);

  let h = await bannersHtml();

  h += `<div class="daynav"><h1>${esc(fmtDay(date))}</h1></div>`;
  h += await weekStripHtml(date, slot, sessions, settings);
  if (date !== today) h += `<div style="text-align:center;margin:-6px 0 10px"><button class="linkbtn" data-action="day-today">Zu heute springen</button></div>`;

  h += `<div class="seg big">${['morgen', 'abend'].map((s) =>
    `<button data-action="slot" data-slot="${s}" class="${slot === s ? 'on' : ''}">${SLOT_LABEL[s]}</button>`).join('')}</div>`;

  // Fotos
  const byAngle = new Map(photos.map((p) => [p.angle, p]));
  const missing = angles.filter((a) => !byAngle.has(a));
  const extra = photos.filter((p) => !angles.includes(p.angle));
  const thumbFor = (p) => `<button class="thumb" data-action="photo-view" data-id="${p.id}">
      <img src="${blobUrl(p.thumb || p.blob)}" alt="${esc(ANGLE_LABELS[p.angle])}">
      <span class="tlabel">${esc(ANGLE_LABELS[p.angle])}</span>${p.warnings?.length ? '<span class="warn-dot"></span>' : ''}</button>`;
  const warnText = photos.filter((p) => p.warnings?.length)
    .map((p) => `${ANGLE_LABELS[p.angle]}: ${p.warnings.map((w) => (w === 'dunkel' ? 'zu dunkel' : w === 'hell' ? 'zu hell' : w)).join(', ')}`);
  let btnLabel = 'Fotos aufnehmen';
  if (photos.length && missing.length) btnLabel = `Fehlende aufnehmen (${missing.length})`;
  if (!missing.length) btnLabel = 'Alle neu aufnehmen';
  h += `<section class="card">
    <div class="card-head"><div class="card-title">Fotos</div><div class="card-sub">${photos.length} von ${angles.length}</div></div>
    <p class="hint"><strong>${SLOT_LABEL[slot]}:</strong> ${SLOT_HINT[slot]} Gleicher Ort, gleiches Licht, gleicher Abstand.</p>
    <div class="thumbs">
      ${angles.map((a) => (byAngle.has(a) ? thumbFor(byAngle.get(a)) : `<div class="thumb empty">${esc(ANGLE_LABELS[a])}</div>`)).join('')}
      ${extra.map(thumbFor).join('')}
    </div>
    ${warnText.length ? `<p class="hint" style="color:var(--warm)">Hinweis: ${esc(warnText.join(' · '))}. Bei Bedarf Foto antippen und neu aufnehmen.</p>` : ''}
    <button class="btn ${missing.length ? 'primary' : ''} block" data-action="capture">${btnLabel}</button>
  </section>`;

  // Gesichtskarte
  if (photos.length) {
    const days = await db.getAll('days');
    const faceSes = (await import('./analysis.js')).faceSessions(sessions, prodById);
    h += await mapCardHtml(date, slot, photos, { days, sessions: faceSes, productsById: prodById, firstUseMap: firstUse(sessions) });
  }

  // Pflege
  if (settings.inputs.pflege) {
    const applied = session.products || [];
    const order = new Map(applied.map((e, i) => [e.id, i + 1]));
    h += `<section class="card"><div class="card-head"><div class="card-title">Pflege</div>
      <div class="card-sub">${applied.length ? `${applied.length} aufgetragen` : 'Reihenfolge = Antippen'}</div></div>`;
    if (!active.length && !applied.length) {
      h += `<p class="hint">Noch keine Produkte angelegt.</p>
        <button class="btn primary block" data-action="tab" data-tab="produkte">Produkt anlegen</button>`;
    } else {
      if (!applied.length && !session.water && prev) {
        const names = prev.products.map((e) => prodById.get(e.id)?.name).filter(Boolean).join(', ');
        const label = prev.date === addDays(date, -1) ? 'Wie gestern' : `Wie am ${fmtDayShort(prev.date)}`;
        h += `<button class="btn block" data-action="prod-same" data-from="${prev.id}" style="margin-bottom:12px">
          ↺ ${label}<span class="muted small" style="font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:55%">${esc(names)}</span></button>`;
      }
      // 3.9: „Nur mit Wasser gewaschen“ (statt Waschgel) – zählt in der Auswertung als Reinigung ohne Produkt
      if (settings.inputs.wasser !== false) {
        h += `<button class="prod-row water ${session.water ? 'on' : ''}" data-action="water-toggle" style="margin-bottom:8px">
          <span class="num">${session.water ? '✓' : ''}</span><span class="nm">Nur mit Wasser gewaschen</span></button>`;
      }
      // 3.8: untereinander, gleich breit; ausgewählte oben in der Reihenfolge des Antippens
      const shown = applied.map((e) => prodById.get(e.id)).filter(Boolean);
      for (const p of active) if (!order.has(p.id)) shown.push(p);
      // 3.10.0: Zinksalbe / Pickel-Patch: Stellen auf der Karte; Antippen öffnet die Karte
      const entryOf = new Map(applied.map((e) => [e.id, e]));
      h += `<div class="prod-rows">${shown.map((p) => {
        const n = order.get(p.id);
        const spot = isSpotProduct(p);
        const ent = entryOf.get(p.id), k = ent?.spots?.length || 0;
        const sub = spot ? (n ? (ent.whole ? 'ganzes Gesicht' : k === 1 ? '1 Stelle' : `${k} Stellen`)
          : p.type === 'Zinksalbe' ? 'Stellen antippen oder ganzes Gesicht' : 'Stellen auf der Karte antippen') : '';
        return `<button class="prod-row ${n ? 'on' : ''}" data-action="prod-toggle" data-id="${p.id}">
          <span class="num">${n || ''}</span><span class="nm">${esc(p.name)}${sub ? `<span class="sub">${sub}</span>` : ''}</span>${p.favorite ? '<span class="star">★</span>' : ''}</button>`;
      }).join('')}</div>`;
      if (applied.length || session.water) h += `<div style="margin-top:10px"><button class="linkbtn" data-action="prod-reset">Auswahl leeren</button></div>`;
    }
    h += `</section>`;
  }

  // Tag (einmal täglich)
  const dayFields = [];
  if (settings.inputs.zucker) dayFields.push(['zucker', 'Zucker', ZUCKER.map((v) => [v, v[0].toUpperCase() + v.slice(1)])]);
  if (settings.inputs.sport) dayFields.push(['sport', 'Sport', [[true, 'Ja'], [false, 'Nein']]]);
  if (settings.inputs.rasur) dayFields.push(['rasur', 'Rasur', [[true, 'Ja'], [false, 'Nein']]]);
  if (dayFields.length) {
    h += `<section class="card"><div class="card-head"><div class="card-title">Tag</div><div class="card-sub">einmal täglich</div></div>`;
    for (const [field, label, opts] of dayFields) {
      h += `<div class="field-row"><div class="label">${label}</div><div class="seg">${opts.map(([v, l]) =>
        `<button data-action="day-set" data-field="${field}" data-value="${String(v)}" class="${day[field] === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
    }
    h += `</section>`;
  }
  return h;
};

// ---------- Wochenleiste ----------
// Montag bis Sonntag, je Tag zwei Kacheln (Morgens/Abends): schwarz = alle Fotos,
// grau = etwas eingetragen (einzelne Fotos oder Pflege), leer = nichts.
// Wischen oder Pfeile blättern wochenweise.
const WEEK_LETTERS = ['M', 'D', 'M', 'D', 'F', 'S', 'S'];
const TILE_LABEL = { full: 'alle Fotos', part: 'etwas eingetragen', empty: 'nichts eingetragen' };
const SLOT_ICON = {
  morgen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></svg>',
  abend: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
};

async function weekStripHtml(date, slot, sessions, settings) {
  const today = todayStr();
  const photoCounts = await db.photoCountsBySession();
  const nAngles = Math.max(1, enabledAngles(settings).length);
  const status = new Map();
  let first = today;
  const note = (k, d, st) => { if (status.get(k) !== 'full') status.set(k, st); if (d < first) first = d; };
  for (const [k, n] of photoCounts) note(k, k.slice(0, 10), n >= nAngles ? 'full' : 'part');
  for (const s of sessions) if (s.products?.length) note(s.id, s.date, 'part');

  // Wochen: ab der ersten Eintragung (mindestens 3 Wochen zurück) bis zur aktuellen, höchstens 2 Jahre
  const lastWeek = mondayOf(today), curWeek = mondayOf(date);
  let start = mondayOf([first, addDays(today, -21), date].sort()[0]);
  if (daysBetween(start, lastWeek) > 7 * 103) start = [addDays(lastWeek, -7 * 103), curWeek].sort()[0];
  let weeks = '';
  for (let w = start; w <= lastWeek; w = addDays(w, 7)) {
    let days = '';
    for (let i = 0; i < 7; i++) {
      const d = addDays(w, i), future = d > today, sel = d === date;
      const tiles = ['morgen', 'abend'].map((s) => {
        const st = status.get(sid(d, s)) || 'empty';
        return `<button class="wtile ${st}${sel && s === slot ? ' on' : ''}" data-action="pick" data-date="${d}" data-slot="${s}"${future ? ' disabled' : ''}
          aria-label="${esc(fmtDay(d))}, ${SLOT_LABEL[s]}: ${TILE_LABEL[st]}">${SLOT_ICON[s]}</button>`;
      }).join('');
      days += `<div class="wday${sel ? ' sel' : ''}${d === today ? ' today' : ''}${future ? ' future' : ''}">
        <button class="wnum" data-action="pick" data-date="${d}"${future ? ' disabled' : ''} aria-label="${esc(fmtDay(d))}"><span>${WEEK_LETTERS[i]}</span><b>${Number(d.slice(8))}</b></button>${tiles}</div>`;
    }
    weeks += `<div class="week${w === curWeek ? ' cur' : ''}" data-w="${w}" data-label="${esc(fmtWeek(w))}">${days}</div>`;
  }
  return `<div class="wnav">
      <button class="iconbtn" data-action="week-scroll" data-dir="-1" aria-label="Vorherige Woche">‹</button>
      <span class="wlabel">${esc(fmtWeek(curWeek))}</span>
      <button class="iconbtn" data-action="week-scroll" data-dir="1" aria-label="Nächste Woche">›</button>
    </div>
    <div class="weeks" data-sel="${date}_${slot}">${weeks}</div>`;
}

// Welche Woche gerade zu sehen ist (bleibt beim Neuzeichnen stehen, solange derselbe Tag gewählt ist)
function weeksPosition() {
  const wk = view.querySelector('.weeks');
  if (!wk) return null;
  const i = Math.round(wk.scrollLeft / Math.max(1, wk.clientWidth));
  return { sel: wk.dataset.sel, w: wk.children[i]?.dataset.w };
}
function setupWeeks(prev) {
  const wk = view.querySelector('.weeks');
  if (!wk) return;
  const pages = [...wk.children];
  let target = wk.querySelector('.week.cur');
  if (prev && prev.sel === wk.dataset.sel) target = pages.find((p) => p.dataset.w === prev.w) || target;
  if (target) wk.scrollLeft = target.offsetLeft;
  const label = view.querySelector('.wlabel'), [bp, bn] = view.querySelectorAll('.wnav .iconbtn');
  const upd = () => {
    const i = Math.max(0, Math.min(pages.length - 1, Math.round(wk.scrollLeft / Math.max(1, wk.clientWidth))));
    if (label) label.textContent = pages[i].dataset.label;
    if (bp) bp.disabled = i <= 0;
    if (bn) bn.disabled = i >= pages.length - 1;
  };
  upd();
  wk.addEventListener('scroll', upd, { passive: true });
}
actions['week-scroll'] = (el) => {
  const wk = view.querySelector('.weeks');
  if (wk) wk.scrollBy({ left: Number(el.dataset.dir) * wk.clientWidth, behavior: 'smooth' });
};
actions.pick = (el) => {
  const d = el.dataset.date;
  if (!d || d > todayStr()) return;
  state.date = d;
  state.autoDate = d === todayStr();
  if (el.dataset.slot) {
    state.slot = el.dataset.slot;
    state.autoSlot = state.autoDate && state.slot === autoSlotNow();
  }
  render();
};

actions['day-prev'] = () => { state.date = addDays(state.date, -1); state.autoDate = false; render(); };
actions['day-next'] = () => {
  if (state.date >= todayStr()) return;
  state.date = addDays(state.date, 1);
  state.autoDate = state.date === todayStr();
  render();
};
actions['day-today'] = () => { state.date = todayStr(); state.autoDate = true; state.slot = autoSlotNow(); state.autoSlot = true; render(); };
actions.slot = (el) => { state.slot = el.dataset.slot; state.autoSlot = false; render(); };

actions['day-set'] = async (el) => {
  const field = el.dataset.field;
  let v = el.dataset.value;
  if (v === 'true') v = true; else if (v === 'false') v = false;
  const day = await getDay(state.date);
  day[field] = day[field] === v ? null : v;
  await saveDay(day);
  render();
};

actions['prod-toggle'] = async (el) => {
  const s = await getSession(state.date, state.slot);
  const id = el.dataset.id;
  const prod = await db.get('products', id);
  if (isSpotProduct(prod)) { await openSpots(s, prod); return; }
  const i = s.products.findIndex((e) => e.id === id);
  if (i >= 0) s.products.splice(i, 1);
  else {
    s.products.push({ id, at: Date.now() });
    // Waschgel gewählt → nicht „nur Wasser“
    const p = await db.get('products', id);
    if (p?.type === 'Reinigung') s.water = false;
  }
  await saveSession(s);
  render();
};
actions['water-toggle'] = async () => {
  const s = await getSession(state.date, state.slot);
  s.water = !s.water;
  if (s.water) {
    // nur Wasser → gewählte Reinigungsprodukte abwählen
    const prods = new Map((await db.getAll('products')).map((p) => [p.id, p]));
    s.products = s.products.filter((e) => prods.get(e.id)?.type !== 'Reinigung');
  }
  await saveSession(s);
  render();
};
actions['prod-same'] = async (el) => {
  const from = await db.get('sessions', el.dataset.from);
  if (!from) return;
  const s = await getSession(state.date, state.slot);
  const now = Date.now();
  s.products = from.products.map((e, i) => ({ id: e.id, at: now + i, ...(e.spots ? { spots: e.spots.map((x) => ({ ...x })) } : {}), ...(e.whole ? { whole: true } : {}) }));
  s.water = !!from.water;
  await saveSession(s);
  render();
};
// 3.10.0: Stellen für Zinksalbe / Pickel-Patch auf der Gesichtskarte antippen. Karte dieser Fotoserie,
// sonst die letzte davor; zur Orientierung mit den Pickeln und Pickelmalen von heute.
async function openSpots(s, prod) {
  const an = await import('./analysis.js');
  const maps = (await an.allMaps()).filter((m) => m.blob && (m.date < s.date || (m.date === s.date && (s.slot === 'abend' || m.slot === 'morgen'))));
  maps.sort((a, b) => (a.date + (a.slot === 'abend' ? 1 : 0)).localeCompare(b.date + (b.slot === 'abend' ? 1 : 0)));
  const map = maps.find((m) => m.sessionId === s.id) || maps.at(-1);
  const i = s.products.findIndex((e) => e.id === prod.id);
  const save = async (spots, { whole = false } = {}) => {
    const cur = await getSession(s.date, s.slot);
    const j = cur.products.findIndex((e) => e.id === prod.id);
    const ent = j >= 0 ? { ...cur.products[j], spots } : { id: prod.id, at: Date.now(), spots };
    if (whole) ent.whole = true; else delete ent.whole;
    if (j >= 0) cur.products[j] = ent; else cur.products.push(ent);
    await saveSession(cur);
  };
  if (!map) {
    // ohne Gesichtskarte: nur an/aus
    const cur = await getSession(s.date, s.slot);
    const j = cur.products.findIndex((e) => e.id === prod.id);
    if (j >= 0) { cur.products.splice(j, 1); await saveSession(cur); render(); return; }
    // 3.13.0: Zinksalbe – ganzes Gesicht oder einzelne Pickel?
    let whole = false;
    if (prod.type === 'Zinksalbe') {
      const c = await choiceDialog('Zinksalbe – wo?', [{ key: 'whole', label: 'Auf ganzem Gesicht verteilt' }, { key: 'spot', label: 'Nur auf einzelne Pickel' }]);
      if (!c) return;
      whole = c === 'whole';
    }
    cur.products.push({ id: prod.id, at: Date.now(), ...(whole ? { whole: true } : {}) });
    await saveSession(cur);
    if (!whole) toast('Noch keine Gesichtskarte – Stellen lassen sich nach der ersten Fotoserie eintragen', 3500);
    render();
    return;
  }
  const { active, marks } = an.pimplesAt(await an.loadPimples(), s.date, s.slot);
  const url = URL.createObjectURL(map.blob);
  const me = await import('./mapedit.js');
  me.openSpotPicker({
    title: `${prod.type === 'Pickel-Patch' ? 'Patch' : 'Zinksalbe'} – wo?`,
    sub: map.sessionId === s.id ? '' : `Karte vom ${fmtDayShort(map.date)} ${map.slot === 'morgen' ? 'morgens' : 'abends'}`,
    mapUrl: url, kind: prod.type, items: [...marks, ...active],
    spots: i >= 0 ? s.products[i].spots || [] : [],
    whole: i >= 0 && !!s.products[i].whole,
    canRemove: i >= 0,
    onSave: save,
    onRemove: async () => {
      const cur = await getSession(s.date, s.slot);
      cur.products = cur.products.filter((e) => e.id !== prod.id);
      await saveSession(cur);
    },
    onClose: () => { URL.revokeObjectURL(url); render(); },
  });
}

actions['prod-reset'] = async () => {
  const s = await getSession(state.date, state.slot);
  s.products = [];
  s.water = false;
  await saveSession(s);
  render();
};

// ---------- Fotoserie ----------
actions.capture = async () => {
  const { date, slot, settings } = state;
  const angles = enabledAngles(settings);
  if (!angles.length) { toast('In den Einstellungen mindestens einen Winkel einschalten'); return; }
  const existing = await db.getAllByIndex('photos', 'session', sid(date, slot));
  const have = new Set(existing.map((p) => p.angle));
  let todo = angles.filter((a) => !have.has(a));
  if (!todo.length) {
    if (!(await confirmDialog('Alle Fotos dieses Zeitpunkts neu aufnehmen? Die bisherigen werden dabei ersetzt.', { ok: 'Neu aufnehmen' }))) return;
    todo = angles;
  }
  if (date !== todayStr()) {
    if (!(await confirmDialog(`Die Fotos werden ${fmtDay(date)} (${SLOT_LABEL[slot]}) zugeordnet. Trotzdem aufnehmen?`, { ok: 'Aufnehmen' }))) return;
  }
  const cap = await import('./capture.js');
  const samples = await db.kvGet('pitchSamples', []);
  const pitchRef = samples.length >= 3 ? median(samples) : null;
  const urls = [];
  await cap.openCapture({
    angles: todo,
    settings,
    pitchRef,
    hint: SLOT_HINT[slot],
    onCamera: async (facing) => {
      state.settings.camera = facing === 'environment' ? 'hinten' : 'vorne';
      await saveSettings(state.settings);
    },
    onPhoto: async (angle, blob, metaIn) => {
      const { lmCrop, ...meta } = metaIn; // Gesichtspunkte von der Aufnahme (Ersatz für die Karte)
      if (blob.type && blob.type !== 'image/jpeg') blob = await toJpeg(blob);
      const { thumb, width, height, brightness } = await makeThumb(blob);
      const warnings = [];
      if (brightness < 60) warnings.push('dunkel');
      if (brightness > 230) warnings.push('hell');
      const old = (await db.getAllByIndex('photos', 'session', sid(date, slot))).filter((p) => p.angle === angle);
      for (const o of old) await db.del('photos', o.id);
      await db.put('photos', {
        id: uid(), sessionId: sid(date, slot), date, slot, angle, takenAt: Date.now(),
        blob, thumb, width, height, warnings, lmCapture: lmCrop || null,
        meta: { ...meta, photoBrightness: Math.round(brightness) },
      });
      await saveSession(await getSession(date, slot));
      if (angle === 'vorne' && !meta.manual && meta.pitch != null) {
        const arr = await db.kvGet('pitchSamples', []);
        arr.push(meta.pitch);
        while (arr.length > 15) arr.shift();
        await db.kvSet('pitchSamples', arr);
      }
      const u = URL.createObjectURL(thumb);
      urls.push(u);
      return u;
    },
  });
  urls.forEach((u) => URL.revokeObjectURL(u));
  kickMap(sid(date, slot));
  const mi = cap.modelInfo;
  if (mi.source || mi.error) await db.kvSet('modelInfo', { source: mi.source, delegate: mi.delegate, error: mi.error, at: Date.now() });
  render();
};

actions['photo-view'] = async (el) => {
  const p = await db.get('photos', el.dataset.id);
  if (!p) return;
  const url = URL.createObjectURL(p.blob);
  const m = p.meta || {};
  const facts = [
    `${fmtDayShort(p.date)} ${SLOT_LABEL[p.slot]}, ${fmtTime(p.takenAt)} Uhr`,
    m.camera ? (m.camera === 'environment' ? 'Rückkamera' : 'Frontkamera') : null,
    m.photoW ? `Foto ${m.photoW}×${m.photoH}${m.crop ? `, Gesicht ${p.width}×${p.height}` : ''}` : (p.width ? `${p.width}×${p.height}` : null),
    m.method === 'takePhoto' ? 'Kamerafoto' : m.method === 'frame-hires' ? 'Videobild, volle Größe' : m.method === 'frame-licht' ? 'Videobild (Vorschaugröße – Licht wich in voller Größe ab)' : 'Videobild',
    m.sharpness != null ? `Schärfe ${Math.round(m.sharpness)}${m.sharpnessRef ? ` (üblich ${Math.round(m.sharpnessRef)})` : ''}${m.retried ? ', einmal wiederholt' : ''}` : null,
    m.manual ? 'manuell ausgelöst' : (m.autoGuided ? 'automatisch ausgelöst' : null),
    m.yaw != null ? `Drehung ${m.yaw}°, Neigung ${Math.round((m.pitch - (m.pitchRef || 0)) * 10) / 10}°, Abstand ${m.faceSize}` : null,
    m.photoBrightness != null ? `Helligkeit ${m.photoBrightness}` : null,
  ].filter(Boolean).join(' · ');
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<div class="vbar"><button class="btn small" data-v="close">Schließen</button>
      <div class="grow" style="text-align:center">${esc(ANGLE_LABELS[p.angle] || p.angle)}</div>
      <button class="btn small" data-v="del">Löschen</button></div>
    <div class="vimg"><img src="${url}" alt=""></div>
    <div class="vfoot">${esc(facts)}${p.warnings?.length ? `<br>Hinweis: ${esc(p.warnings.join(', '))}` : ''}<br><span class="muted">Foto antippen: vergrößern bzw. zurück</span></div>`;
  document.body.appendChild(v);
  const shut = () => { v.remove(); URL.revokeObjectURL(url); };
  v.addEventListener('click', async (e) => {
    const im = e.target.closest('.vimg img');
    if (im) {
      // 1 Bildpunkt = 1 Bildschirmpunkt; an der angetippten Stelle bleiben
      const box = v.querySelector('.vimg');
      const zoom = !box.classList.contains('zoom');
      const r = im.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      box.classList.toggle('zoom', zoom);
      if (zoom) {
        // volle Auflösung (1 Bildpunkt = 1 Bildschirmpunkt), mindestens aber 2,5-fach
        im.style.width = `${Math.max(im.naturalWidth / (window.devicePixelRatio || 1), box.clientWidth * 2.5)}px`;
        box.scrollLeft = fx * im.offsetWidth - box.clientWidth / 2;
        box.scrollTop = fy * im.offsetHeight - box.clientHeight / 2;
      } else im.style.width = '';
      return;
    }
    const b = e.target.closest('[data-v]');
    if (!b) return;
    if (b.dataset.v === 'close') shut();
    if (b.dataset.v === 'del') {
      if (await confirmDialog('Dieses Foto löschen?', { ok: 'Löschen', danger: true })) {
        await db.del('photos', p.id);
        // Was aus dem Foto berechnet wurde, zählt nicht mehr: Vorschläge weg; ohne weitere Fotos
        // der Sitzung auch die Karte (Pickel dieser Sitzung fallen über loadPimples heraus)
        try {
          const left = await db.getAllByIndex('photos', 'session', p.sessionId);
          if (!left.length) await db.del('maps', p.sessionId);
          await (await import('./suggest.js')).forgetPhoto(p.id, p.sessionId);
        } catch (e) { console.warn(e); }
        shut();
        render();
      }
    }
  });
};



// ---------------------------------------------------------------------------
// GESICHTSKARTE (Version 2)
// ---------------------------------------------------------------------------
const MAP_PENDING = new Set();
const MAP_FAILED = new Map(); // sid → { msg, at, tries }
function fmtNum(x, d = 1) { return Number(x).toFixed(d).replace('.', ','); }
function dayDiff(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

// Veraltete oder fehlende Karten nach und nach im Hintergrund nachrechnen – egal welcher Bereich
// offen ist (nicht während der Aufnahme). Sonst fehlen sie in Grundton und Auswertung.
async function kickBackgroundMaps() {
  if (MAP_PENDING.size || document.hidden || document.querySelector('.cam')) return;
  const [photoSids, mapsRaw] = await Promise.all([db.photoSessionIds(), db.getAll('maps')]);
  const mapBy = new Map(mapsRaw.map((m) => [m.sessionId, m]));
  const photos = await Promise.all([...photoSids].map(async (s) => [s, await db.getAllKeysByIndex('photos', 'session', s)]));
  const todo = photos.filter(([s, ids]) => {
    const m = mapBy.get(s);
    return !MAP_FAILED.has(s) && (!m || m.version !== MAP_VERSION || m.sig !== [...ids].sort().join(','));
  }).map(([s]) => s).sort().reverse(); // neueste zuerst
  if (todo.length) kickMap(todo[0], { background: true });
}

function kickMap(s, opts) {
  if (MAP_PENDING.has(s) || (MAP_FAILED.has(s) && !opts?.force)) return;
  MAP_PENDING.add(s);
  const tries = (MAP_FAILED.get(s)?.tries || 0) + 1;
  MAP_FAILED.delete(s);
  import('./analysis.js')
    .then((an) => an.ensureMap(s, opts))
    .catch((e) => {
      console.error(e);
      const msg = e?.message || String(e);
      MAP_FAILED.set(s, { msg, at: Date.now(), tries });
      import('./diag.js').then((d) => d.log('karte', `${s}: fehlgeschlagen (Versuch ${tries}) – ${msg}`)).catch(() => {});
      toast('Gesichtskarte: ' + msg, 6000);
    })
    .finally(() => {
      MAP_PENDING.delete(s);
      const here = (state.tab === 'heute' && sid(state.date, state.slot) === s) || state.tab === 'auswertung';
      if (here && !document.querySelector('.sheet-wrap, .cam, .viewer, .mapview')) render();
      setTimeout(() => kickBackgroundMaps().catch(() => {}), 400);
    });
}

function zoneIrrText(z) {
  const name = esc(ZONE_LABELS[z.zone]);
  return z.share >= 1 ? `${name} (+${fmtNum(z.pct, 0)} %)` : `${name}, auf ${fmtNum(z.share * 100, 0)} % der Fläche (+${fmtNum(z.pct, 0)} %)`;
}

// Mehr neue Pickel als üblich – mit starken Wirkstoffen davor und Einordnung
// 3.9.2: kürzer, ohne Quellenangaben
function flareAssessText(ev) {
  const a = ev.assessment;
  if (!a) return '';
  const label = [...ev.strong.map((g) => g.label), ...newOnly(ev).map((x) => `„${x.name}“`)].join(' oder ');
  let t;
  if (a.kind === 'reizung') {
    t = `Zeichen gereizter Haut: ${a.signs.join('; ')}. Die Pickel kommen dann eher von der Reizung als von der übrigen Pflege.`
      + (a.irritants.length ? ` Mögliche Auslöser: ${a.irritants.join(', ')}.` : '');
  } else if (a.kind === 'anfang') {
    t = `${a.group} erst seit ${a.days} Tag${a.days === 1 ? '' : 'en'} – in den ersten 4–6 Wochen kann es erst schlechter werden („Purging“).`;
  } else {
    t = `Keine Reizung erfasst. Ob es an ${label} liegt, zeigt sich, wenn es sich wiederholt.`;
  }
  if (a.load) t += ` Dazu: ${a.load}.`;
  return esc(t);
}
// 3.9.12: neues Produkt? (Produktname ggf. mit Konzentration „Name (15 %)“)
const isNewProd = (ev, p) => (ev.newOnes || []).some((x) => p === x.name || p.startsWith(`${x.name} (`));
// neue Produkte ohne starken Wirkstoff (die mit starkem Wirkstoff stehen schon beim Wirkstoff)
const newOnly = (ev) => (ev.newOnes || []).filter((x) => !ev.strong.some((g) => g.products.some((p) => p === x.name || p.startsWith(`${x.name} (`))));
function flareHtml(ev, { title = true } = {}) {
  let h = `${title ? '<strong>Mehr neue Pickel als üblich:</strong> ' : ''}${ev.n} neu markiert, üblich wären etwa ${fmtNum(ev.expected)}${ev.mixed ? ' (Vergleich noch ungenau)' : ''}.`;
  // 3.9.12: neue Produkte stehen mit dabei (mit starkem Wirkstoff: beim Wirkstoff als „(neu)“)
  const before = [
    ...ev.strong.map((g) => `${esc(g.label)}${g.products.length ? ` aus ${esc(g.products.map((p) => `„${p}“${isNewProd(ev, p) ? ' (neu)' : ''}`).join(', '))}` : ''} ${esc(g.uses.join(', '))}`),
    ...newOnly(ev).map((x) => `„${esc(x.name)}“ (neu) ${esc(x.uses.join(', '))}`),
  ];
  if (before.length) h += `<br><span class="small">Davor (48 Std.): ${before.join(' · ')}</span>`;
  if (ev.assessment) h += `<br><span class="small">${flareAssessText(ev)}</span>`;
  else if (ev.others.length) h += `<br><span class="small">Davor: ${esc(ev.others.join(', '))}</span>`;
  return h;
}

function cellsPath(cells) {
  const w = 100 / GRID;
  return cells.map((c) => `M${((c % GRID) * w).toFixed(3)} ${(Math.floor(c / GRID) * w).toFixed(3)}h${w.toFixed(3)}v${w.toFixed(3)}h-${w.toFixed(3)}Z`).join('');
}

function sugCircles(sugs, r = 2) {
  return sugs.map((x) => {
    const c = `cx="${(x.u * 100).toFixed(2)}" cy="${(x.v * 100).toFixed(2)}" r="${r}"`;
    return `<circle ${c} class="mkr sug-bg"/><circle ${c} class="mkr sug"/>`;
  }).join('');
}

function mapFigure(src, { active = [], marks = [], areas = [], sugs = [], tapSid = null, overlay = null } = {}) {
  const circ = (p, dashed) => `<circle cx="${(p.u * 100).toFixed(2)}" cy="${(p.v * 100).toFixed(2)}" r="${2 * markerScale(p)}" class="${markerClass(p)}${dashed ? ' dashed' : ''}"/>`;
  const pim = active.map((p) => circ(p, false)).join('');
  const mk = marks.map((p) => circ(p, true)).join('');
  const ar = areas.length ? `<path class="area" d="${cellsPath(areas.flatMap((a) => a.cells))}"/>` : '';
  return `<div class="map-wrap" ${tapSid ? `data-action="map-edit" data-sid="${tapSid}"` : ''}>
    <img src="${src}" alt="Gesichtskarte">${overlay ? `<img class="heat" src="${overlay}" alt="">` : ''}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none">${ar}${mk}${pim}${sugCircles(sugs)}</svg></div>`;
}

// ---------- Automatische Erkennung (Version 3) ----------
const SUG_FAILED = new Set();
function rerenderIfHere(s) {
  const here = state.tab === 'heute' && sid(state.date, state.slot) === s;
  if (here && !document.querySelector('.sheet-wrap, .cam, .viewer, .mapview, .mapedit')) render();
}
function kickSuggest(s, opts) {
  if (state.settings.detect === false || (SUG_FAILED.has(s) && !opts?.force)) return;
  SUG_FAILED.delete(s);
  import('./suggest.js').then(async (sg) => {
    if (sg.isRunning(s)) return;
    if (!opts?.force && !(await sg.needsRun(s))) return;
    const job = sg.ensureSuggestions(s, {
      force: !!opts?.force,
      onStatus: (m) => { const el = document.querySelector(`[data-sug-msg="${s}"]`); if (el) el.textContent = m; },
    });
    rerenderIfHere(s); // Hinweis „Pickel werden gesucht …“ zeigen
    job.catch((e) => { console.error(e); SUG_FAILED.add(s); }).finally(() => rerenderIfHere(s));
  }).catch((e) => console.error(e));
}

async function suggestHtml(s) {
  if (state.settings.detect === false) return { html: '', sugs: [] };
  const sg = await import('./suggest.js');
  const sugs = await sg.openSuggestions(s);
  let html = '';
  if (sg.isRunning(s)) {
    html += `<p class="hint sug-status"><span class="spinner"></span><span data-sug-msg="${s}">${esc(sg.suggestState.message[s] || 'Pickel werden gesucht …')}</span></p>`;
  } else if (SUG_FAILED.has(s)) {
    html += `<p class="hint">Automatische Erkennung hat nicht geklappt: ${esc(sg.suggestState.message[s] || '')}</p>
      <button class="btn small block" data-action="sug-retry" data-sid="${s}">Erneut suchen</button>`;
  } else {
    kickSuggest(s);
  }
  if (sugs.length) {
    html += `<button class="btn primary block" data-action="sug-review" data-sid="${s}">${sugs.length} Vorschl${sugs.length === 1 ? 'ag' : 'äge'} prüfen</button>
      <p class="hint small">Gestrichelte Kreise auf der Karte: von der App gefunden, noch nicht bestätigt.</p>`;
  }
  return { html, sugs };
}

actions['sug-retry'] = (el) => { kickSuggest(el.dataset.sid, { force: true }); setTimeout(render, 50); };
actions['sug-review'] = (el) => openSuggestionReview(el.dataset.sid);

async function openSuggestionReview(sidv, { startId = null, onDone = null } = {}) {
  const sg = await import('./suggest.js');
  let list = await sg.openSuggestions(sidv);
  if (startId) list = [...list.filter((x) => x.id === startId), ...list.filter((x) => x.id !== startId)];
  if (!list.length) { toast('Keine offenen Vorschläge'); return; }
  let i = 0, decided = 0, busy = false;
  const el = openSheet(`
    <div class="sheet-head"><h2>Vorschläge prüfen</h2><button class="linkbtn" data-action="sheet-close">Fertig</button></div>
    <div class="sug-body"></div>`, {
    full: true,
    onClose: () => { if (onDone) onDone(); else render(); },
  });
  async function show() {
    const x = list[i];
    const body = el.querySelector('.sug-body');
    if (!x) {
      closeSheet();
      toast(decided ? 'Alle Vorschläge geprüft – danke!' : 'Keine weiteren Vorschläge');
      return;
    }
    const isMal = x.cls === 'pickelmal';
    const pre = isMal ? (x.color === 'braun' ? 'braun' : 'rot') : 'pickel';
    body.innerHTML = `
      <p class="hint">${i + 1} von ${list.length} · ${esc(ZONE_LABELS[x.zone] || '')}${x.angle ? ` · Foto ${esc((ANGLE_LABELS[x.angle] || x.angle).toLowerCase())}` : ''}</p>
      <div class="sug-crop"><div class="sug-ph">Foto wird geladen …</div></div>
      <p class="sug-q">Die App meint: <strong>${isMal ? 'Pickelmal' : 'Pickel'}</strong> <span class="muted">(${esc(sg.confidenceText(x.score))})</span>. Was ist an der markierten Stelle?</p>
      <div class="sug-choices">
        ${[['pickel', 'Pickel'], ['rot', 'Pickelmal rot'], ['braun', 'Pickelmal braun'], ['nichts', 'Nichts davon']].map(([k, l]) =>
          `<button class="btn ${k === pre ? 'primary' : ''}" data-sg="${k}">${l}</button>`).join('')}
      </div>
      <button class="btn ghost block" data-sg="skip">Später entscheiden</button>`;
    const c = await sg.suggestionCrop(x, 640).catch(() => null);
    if (list[i] !== x) return;
    const box = body.querySelector('.sug-crop');
    if (c) { c.className = 'sug-canvas'; box.innerHTML = ''; box.appendChild(c); }
    else box.innerHTML = '<div class="sug-ph">Foto nicht mehr vorhanden – die Stelle siehst du auf der Gesichtskarte.</div>';
  }
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sg]');
    if (!b || busy) return;
    busy = true;
    try {
      if (b.dataset.sg !== 'skip') {
        let sameAs = null;
        if (b.dataset.sg === 'pickel') {
          const r = await askReflare(list[i].u, list[i].v, list[i].date);
          if (!r) return; // abgebrochen → derselbe Vorschlag bleibt offen
          sameAs = r.same || null;
        }
        await sg.decide(list[i], b.dataset.sg, { sameAs });
        decided++;
      }
      i++;
      await show();
    } finally { busy = false; }
  });
  show();
}


async function mapCardHtml(date, slot, photos, ctx) {
  const s = sid(date, slot);
  const map = await db.get('maps', s);
  const sig = photos.map((p) => p.id).sort().join(',');
  const head = `<div class="card-head"><div class="card-title">Gesichtskarte</div><div class="card-sub">${SLOT_LABEL[slot]}</div></div>`;
  if (!map || map.sig !== sig || map.version !== MAP_VERSION) {
    const fail = MAP_FAILED.get(s);
    if (fail) {
      const net = /laden|fetch|network|netz/i.test(fail.msg) ? ' Beim ersten Mal braucht die Gesichtserkennung Internet.' : '';
      return `<section class="card">${head}<p class="hint">Die Karte konnte nicht berechnet werden.${net}</p>
        <p class="hint small">Grund: ${esc(fail.msg)}<br>${fail.tries > 1 ? `Versuch ${fail.tries}, ` : ''}zuletzt um ${fmtTime(fail.at)} Uhr</p>
        <button class="btn small block" data-action="map-retry" data-sid="${s}">Erneut versuchen</button></section>`;
    }
    kickMap(s);
    const queued = MAP_PENDING.size > 1 ? ' Andere Karten werden gerade auch berechnet – sie kommen nacheinander dran.' : '';
    return `<section class="card">${head}<p class="hint">Wird aus den Fotos berechnet … Das dauert einige Sekunden.${queued}</p><div class="map-wrap loading-map"></div></section>`;
  }
  if (map.error) {
    return `<section class="card">${head}<p class="hint">${esc(map.error)} Das Gesicht sollte gut zu sehen sein – nimm die Fotos bei Bedarf neu auf.</p>
      <button class="btn small block" data-action="map-retry" data-sid="${s}">Erneut berechnen</button></section>`;
  }
  const an = await import('./analysis.js');
  const [maps, pimples] = await Promise.all([an.allMaps(), an.loadPimples()]);
  await an.updateMarks(pimples, maps);
  const { active, marks } = an.pimplesAt(pimples, date, slot);
  const ir = an.irritationForMap(maps, map);
  const areas = an.rednessAreas(an.rednessDelta(maps, map));
  let status;
  if (!ir.ready) {
    // gezählt mit der aktuellen Karte: verglichen wird sie mit den früheren
    status = `<p class="hint">Grundton wird gelernt: ${ir.have + 1} von ${ir.need + 1} ${slot === 'morgen' ? 'Morgen' : 'Abend'}karten. Ab der ${ir.need + 1}. zeigt die App, wo die Haut röter ist als üblich.</p>`;
  } else if (ir.zones.length) {
    const causes = an.causesBefore(map, ctx);
    status = `<div class="alert"><strong>Röter als üblich:</strong> ${ir.zones.map(zoneIrrText).join(', ')}${causes.length ? `<br><span class="small">Davor – ${esc(an.causesText(causes))}</span>` : ''}</div>`;
  } else {
    status = `<p class="hint">Rötung im üblichen Bereich.</p>`;
  }
  if (areas.length) status += `<p class="hint">${areas.length === 1 ? 'Eine größere gerötete Fläche' : `${areas.length} größere gerötete Flächen`}: ${[...new Set(areas.map((a) => ZONE_LABELS[a.zone] || 'Gesicht'))].join(', ')}.</p>`;
  if (ir.ready && ir.shift >= 2.5) status += `<p class="hint small">${shiftText(ir.shift).trim()}</p>`;
  const flare = an.flareFor(date, slot, { ...ctx, maps, pimples, suggestions: an.suggestionsForAnalysis(await db.getAll('suggestions'), state.settings) });
  if (flare?.ready) status += `<div class="alert">${flareHtml(flare)}</div>`;
  const miss = map.missing
    ? `<div class="alert">Auf ${map.lostAngles?.length ? map.lostAngles.map((a) => `„${esc(ANGLE_LABELS[a] || a)}“`).join(' und ') : `${map.missing} Foto${map.missing > 1 ? 's' : ''}`} wurde beim Berechnen kein Gesicht erkannt – dort fehlen Teile der Karte. <button class="linkbtn" data-action="map-retry" data-sid="${s}">Noch einmal suchen</button></div>`
    : '';
  const sug = await suggestHtml(s);
  return `<section class="card">${head}
    ${mapFigure(blobUrl(map.blob), { active, marks, sugs: sug.sugs, tapSid: s })}
    <div class="map-legend"><span><i class="lg-pimple"></i>Pickel ${active.length}</span><span><i class="lg-mark"></i>Pickelmale ${marks.length}</span>${sug.sugs.length ? `<span><i class="lg-sug"></i>Vorschläge ${sug.sugs.length}</span>` : ''}</div>
    ${sug.html}
    <p class="hint small">Karte antippen: vergrößern und Pickel oder Pickelmale markieren.</p>
    ${miss}${status}
    <button class="btn block small" data-action="map-view" data-sid="${s}">Groß ansehen und Verlauf</button>
    <button class="linkbtn small" style="display:block;margin:10px auto 0" data-action="map-retry" data-sid="${s}">Karte neu berechnen</button>
  </section>`;
}

actions['map-retry'] = (el) => { kickMap(el.dataset.sid, { force: true }); toast('Karte wird neu berechnet …', 2500); render(); };
actions['map-view'] = (el) => openMapViewer(el.dataset.sid);

actions['map-edit'] = async (el) => {
  const sidv = el.dataset.sid;
  const map = await db.get('maps', sidv);
  if (!map?.blob) return;
  const [an, me] = await Promise.all([import('./analysis.js'), import('./mapedit.js')]);
  const url = URL.createObjectURL(map.blob);
  await me.openMapEditor({
    sid: sidv, date: map.date, slot: map.slot, mapUrl: url, frame: map.frame || null,
    zoneAt: an.zoneAt, pimplesAt: an.pimplesAt, loadPimples: an.loadPimples,
    loadSuggestions: async () => (state.settings.detect === false ? [] : (await import('./suggest.js')).openSuggestions(sidv)),
    onSuggestion: (x, refresh) => openSuggestionReview(sidv, { startId: x.id, onDone: refresh }),
    onEdit: (p, refresh) => openPimpleSheet(p, { date: map.date, slot: map.slot, onDone: refresh }),
    beforeNewPimple: (u, v) => askReflare(u, v, map.date),
    onInfo: (item) => openTypeInfo(item),
    onClose: () => { URL.revokeObjectURL(url); render(); },
  });
};

// Erklärung (aus der Leiste antippen oder „?“)
function openTypeInfo(item) {
  const list = item ? [item, ...MARK_ITEMS.filter((x) => x !== item)] : MARK_ITEMS;
  openSheet(`
    <div class="sheet-head"><h2>${item ? esc(item.title) : 'Markieren'}</h2><button class="linkbtn" data-action="sheet-close">Fertig</button></div>
    <p class="hint">${item ? 'Zum Markieren das Symbol aus der Leiste auf die Karte ziehen.' : 'Symbol aus der Leiste auf die Karte ziehen. Markierung gedrückt halten = verschieben, antippen = ändern.'}</p>
    <div class="type-list">${list.map((it, i) => `<div class="type-row${item && i === 0 ? ' on' : ''}">${itemIcon(it, 36)}<div><strong>${esc(it.title)}</strong><div class="small">${esc(it.text)}</div></div></div>`).join('')}</div>`, { full: true });
}

async function openPimpleSheet(p, { date = state.date, slot = state.slot, onDone = null } = {}) {
  const d = date;
  const isMal = p.kind === 'mal';
  const active = !p.healedDate || p.healedDate > d;
  // 3.12.0: letzte Fotoserie vor dieser – nach einer Lücke „seit dem letzten Foto“ statt „heute“
  const bk = (dt, sl) => `${dt}${sl === 'abend' ? 1 : 0}`;
  const prev = (await (await import('./analysis.js')).allMaps())
    .filter((m) => bk(m.date, m.slot) < bk(d, slot)).sort((a, b) => bk(a.date, a.slot).localeCompare(bk(b.date, b.slot))).at(-1);
  const since = (dt) => !!prev && dayDiff(prev.date, d) >= 2 && dt <= prev.date; // mind. ein ganzer Tag ohne Fotos dazwischen
  let when = 'heute';
  const between = (a, b) => `zwischen ${fmtDayShort(a)} und ${fmtDayShort(b)}`;
  let info;
  if (active) {
    const n = dayDiff(p.firstDate, d);
    info = n === 0 ? `Heute markiert (${SLOT_LABEL[p.firstSlot] || ''})` : `Seit ${n} Tag${n === 1 ? '' : 'en'} (seit ${fmtDayShort(p.firstDate)})`;
  } else if (p.healedFrom) {
    info = `Abgeheilt ${between(p.healedFrom, p.healedDate)}`;
    if (p.fadedDate) info += p.fadedDate === p.healedDate ? ' · ohne Mal' : ` · Mal verschwunden ${p.fadedFrom ? between(p.fadedFrom, p.fadedDate) : `am ${fmtDayShort(p.fadedDate)}`}`;
  } else {
    const n = dayDiff(p.firstDate, p.healedDate);
    info = `Abgeheilt am ${fmtDayShort(p.healedDate)} nach ${n} Tag${n === 1 ? '' : 'en'}`;
    if (p.fadedDate) info += p.fadedDate === p.healedDate ? ' · ohne Mal' : ` · Mal verschwunden ${p.fadedFrom ? between(p.fadedFrom, p.fadedDate) : `am ${fmtDayShort(p.fadedDate)}`}`;
  }
  if (isMal) {
    const n = dayDiff(p.firstDate, d);
    info = `Selbst markiert ${n === 0 ? 'heute' : `vor ${n} Tag${n === 1 ? '' : 'en'}`}${p.fadedDate ? ` · Mal verschwunden ${p.fadedFrom ? between(p.fadedFrom, p.fadedDate) : `am ${fmtDayShort(p.fadedDate)}`}` : ''}`;
  }
  // Wann? – nur wenn vor dieser Serie mind. ein ganzer Tag ohne Fotos lag und es damals schon da war
  const offer = active ? since(p.firstDate) : !p.fadedDate && since(p.healedDate || p.firstDate);
  if (offer) when = 'seit';
  const whenTxt = () => (when === 'seit' ? `seit ${fmtDayShort(prev.date)}` : fmtDay(d));
  // 3.9.13: Farbe wählbar bei selbst markierten Malen und bei abgeheilten Pickeln mit Mal
  const healedMark = !isMal && !active && !(p.fadedDate && p.fadedDate === p.healedDate);
  const choices = isMal || healedMark ? MARK_ITEMS.filter((x) => x.kind === 'mal') : [];
  const cur = isMal ? itemFor(p) : MARK_ITEMS.find((x) => x.kind === 'mal' && x.markColor === (p.markColor || 'rot'));
  // 3.11.0: Größe bei Pickeln (aktiv oder abgeheilt) – für den fairen Vergleich beim Abheilen
  const sizes = isMal ? [] : MARK_ITEMS.filter((x) => x.kind === 'pickel');
  const curSize = p.size === 'gross' ? 'pg' : p.size === 'normal' ? 'pi' : null;
  const el = openSheet(`
    <div class="sheet-head"><h2>${isMal ? 'Pickelmal' : active ? (p.size === 'gross' ? 'Großer Pickel' : 'Pickel') : 'Pickelmal'}</h2><button class="linkbtn" data-action="sheet-close">Fertig</button></div>
    <p class="hint">${esc(ZONE_LABELS[p.zone] || '')} · ${esc(info)}</p>
    ${sizes.length ? `<h3>Größe</h3>
    <div class="seg size-seg">${sizes.map((it) => `<button class="${it.key === curSize ? 'on' : ''}" data-ps="${it.key}">${it.key === 'pg' ? 'Groß' : 'Normal'}</button>`).join('')}</div>` : ''}
    ${offer ? `<h3>Wann?</h3>
    <div class="seg when-seg"><button class="on" data-when="seit">Seit dem letzten Foto (${esc(fmtDayShort(prev.date))})</button><button data-when="heute">Heute</button></div>
    <p class="hint small">Mindestens ein Tag ohne Fotos – der genaue Tag zählt dann nicht für die Dauer.</p>` : ''}
    ${choices.length ? `<h3>Farbe</h3>
    <div class="type-list pick">${choices.map((it) => `<button class="type-row${it === cur ? ' on' : ''}" data-pt="${it.key}">${itemIcon(it, 32)}<div><strong>${esc(it.title)}</strong><div class="small">${esc(it.text)}</div></div></button>`).join('')}</div>` : ''}
    <p class="hint small">Verschieben: auf der Karte gedrückt halten und ziehen.</p>
    <div class="stack" style="margin-top:12px">
      ${isMal
        ? (!p.fadedDate ? `<button class="btn primary block" data-pp="faded" data-base="Mal ist verschwunden">Mal ist verschwunden (${esc(whenTxt())})</button>` : `<button class="btn block" data-pp="unfade">Doch noch sichtbar</button>`)
          + `<button class="btn block" data-pp="topickel">Doch noch ein Pickel</button>`
        : active
          ? `<button class="btn primary block" data-pp="healed" data-base="Abgeheilt, Pickelmal bleibt">Abgeheilt, Pickelmal bleibt (${esc(whenTxt())})</button>`
            + `<button class="btn block" data-pp="healednomark" data-base="Abgeheilt ohne Mal">Abgeheilt ohne Mal (${esc(whenTxt())})</button>`
          : (!p.fadedDate ? `<button class="btn primary block" data-pp="faded" data-base="Mal ist verschwunden">Mal ist verschwunden (${esc(whenTxt())})</button>` : `<button class="btn block" data-pp="unfade">Doch noch sichtbar</button>`)
            + `<button class="btn block" data-pp="unheal">Doch noch nicht abgeheilt</button>`}
      <button class="btn ghost block" data-pp="delete" style="color:var(--warm)">Löschen</button>
    </div>`, { full: true });
  const done = () => { onDone?.(); };
  el.addEventListener('click', async (e) => {
    const wb = e.target.closest('[data-when]');
    if (wb) {
      when = wb.dataset.when;
      el.querySelectorAll('[data-when]').forEach((b) => b.classList.toggle('on', b === wb));
      el.querySelectorAll('[data-base]').forEach((x) => { x.textContent = `${x.dataset.base} (${whenTxt()})`; });
      return;
    }
    const sz = e.target.closest('[data-ps]');
    if (sz) {
      p.size = sz.dataset.ps === 'pg' ? 'gross' : 'normal';
      el.querySelectorAll('[data-ps]').forEach((b) => b.classList.toggle('on', b === sz));
      if (active) el.querySelector('.sheet-head h2').textContent = p.size === 'gross' ? 'Großer Pickel' : 'Pickel';
      await db.put('pimples', p);
      done();
      return;
    }
    const c = e.target.closest('[data-pt]');
    if (c) {
      const it = MARK_ITEMS.find((x) => x.key === c.dataset.pt);
      if (isMal || healedMark) { p.markColor = it.markColor; p.markType = it.markColor; }
      el.querySelectorAll('[data-pt]').forEach((b) => b.classList.toggle('on', b === c));
      await db.put('pimples', p);
      done();
      return;
    }
    const b = e.target.closest('[data-pp]');
    if (!b) return;
    const act = b.dataset.pp;
    // 3.9.5: selbst markiertes Pickelmal war zu früh – wieder Pickel
    if (act === 'topickel') {
      const an = await import('./analysis.js');
      const old = an.healedNear(await an.loadPimples(), p.u, p.v, d);
      const r = old ? await askSame(old, d) : 'neu';
      if (!r) return;
      if (r === 'same') {
        an.unheal(old);
        await db.put('pimples', old);
        await db.del('pimples', p.id);
        toast(`Pickel wieder aktiv (seit ${fmtDayShort(old.firstDate)})`);
      } else {
        p.kind = 'pickel'; p.type = null; p.markType = null; p.healedDate = null; p.fadedDate = null; p.marks = {};
        delete p.markColor;
        await db.put('pimples', p);
        toast(`Wieder Pickel (seit ${fmtDayShort(p.firstDate)})`);
      }
      closeSheet();
      done();
      render();
      return;
    }
    const from = when === 'seit' && offer ? prev.date : null; // 3.12.0: letzter Tag, an dem es noch da war
    if (act === 'healed') { p.healedDate = d < p.firstDate ? p.firstDate : d; p.marks = {}; p.markType = null; p.fadedDate = null; delete p.fadedFrom; if (from) p.healedFrom = from; else delete p.healedFrom; }
    // 3.9.9: ohne bleibendes Mal – sonst bliebe jede abgeheilte Stelle als Pickelmal stehen, bis man sie wegtippt
    if (act === 'healednomark') { p.healedDate = d < p.firstDate ? p.firstDate : d; p.marks = {}; p.markType = 'kein Mal'; p.fadedDate = p.healedDate; if (from) { p.healedFrom = from; p.fadedFrom = from; } else { delete p.healedFrom; delete p.fadedFrom; } }
    if (act === 'unheal') (await import('./analysis.js')).unheal(p);
    if (act === 'faded') { p.fadedDate = d; if (from) p.fadedFrom = from; else delete p.fadedFrom; }
    if (act === 'unfade') { p.fadedDate = null; delete p.fadedFrom; }
    if (act === 'delete') {
      if (!(await confirmDialog('Diesen Eintrag löschen?', { ok: 'Löschen', danger: true }))) return;
      await db.del('pimples', p.id);
      closeSheet();
      done();
      render();
      return;
    }
    await db.put('pimples', p);
    closeSheet();
    if (act === 'healed') toast('Abgeheilt – bleibt als Pickelmal, bis „Mal ist verschwunden“ gewählt wird');
    if (act === 'healednomark') toast('Abgeheilt ohne Mal');
    done();
    render();
  });
}

// Hier wurde kürzlich ein Pickel als abgeheilt markiert – derselbe? → 'same' | 'neu' | null (abgebrochen)
function askSame(old, date) {
  const n = dayDiff(old.healedDate, date);
  const when = n === 0 ? 'heute' : n === 1 ? 'gestern' : `vor ${n} Tagen`;
  return choiceDialog(`Hier war schon ein Pickel (seit ${fmtDayShort(old.firstDate)}), ${when} als abgeheilt markiert. Ist das derselbe?`, [
    { key: 'same', label: 'Derselbe – doch nicht abgeheilt', primary: true },
    { key: 'neu', label: 'Neuer Pickel' },
  ]);
}

// 3.9.4: Neuer Pickel an der Stelle eines kürzlich abgeheilten → derselbe (doch nicht abgeheilt) oder neu?
// Ergebnis: { neu: true } | { same: pickel } | null (abgebrochen)
async function askReflare(u, v, date) {
  const an = await import('./analysis.js');
  const old = an.healedNear(await an.loadPimples(), u, v, date);
  if (!old) return { neu: true };
  const r = await askSame(old, date);
  if (r === 'neu') return { neu: true };
  if (r !== 'same') return null;
  an.unheal(old);
  await db.put('pimples', old);
  toast(`Pickel wieder aktiv (seit ${fmtDayShort(old.firstDate)})`);
  return { same: old };
}

// Ganzes Gesicht gleichmäßig röter/blasser als üblich – meist das Licht
function shiftText(shift) {
  if (!(Math.abs(shift) >= 2.5)) return '';
  return ` Das ganze Gesicht wirkt ${shift > 0 ? 'röter' : 'blasser'} als sonst – oft liegt das am Licht (z. B. warmes Lampenlicht); das ist hier herausgerechnet.`;
}

// Rötung gegenüber dem Grundton als Farbebene (rot = röter, blau = blasser)
function heatURL(delta) {
  const c = document.createElement('canvas');
  c.width = GRID; c.height = GRID;
  const ctx = c.getContext('2d'), img = ctx.createImageData(GRID, GRID);
  for (let i = 0; i < GRID * GRID; i++) {
    const d = delta[i];
    if (!Number.isFinite(d) || Math.abs(d) < 1) continue;
    const a = Math.min(0.75, (Math.abs(d) - 1) / 4 + 0.15);
    if (d > 0) { img.data[4 * i] = 255; img.data[4 * i + 1] = 40; img.data[4 * i + 2] = 30; }
    else { img.data[4 * i] = 40; img.data[4 * i + 1] = 110; img.data[4 * i + 2] = 255; }
    img.data[4 * i + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

// Häufigkeit: wo in den letzten 30 Tagen Pickel aufgetreten sind
function densityURL(pimples) {
  const S = 128, c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  for (const p of pimples) {
    const g = ctx.createRadialGradient(p.u * S, p.v * S, 0, p.u * S, p.v * S, 7);
    g.addColorStop(0, 'rgba(255,45,30,0.55)');
    g.addColorStop(1, 'rgba(255,45,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(p.u * S - 7, p.v * S - 7, 14, 14);
  }
  return c.toDataURL();
}

async function openMapViewer(startSid) {
  const an = await import('./analysis.js');
  const start = await db.get('maps', startSid);
  if (!start?.blob) return;
  const all = await an.allMaps();
  await an.updateMarks(await an.loadPimples(), all);
  const maps = all.filter((m) => m.slot === start.slot);
  let idx = Math.max(0, maps.findIndex((m) => m.sessionId === startSid));
  let layer = 'pickel';
  let url = null;
  const v = document.createElement('div');
  v.className = 'mapview';
  v.innerHTML = `
    <div class="mv-bar"><button class="btn small" data-mv="close">Schließen</button><div class="grow mv-title"></div></div>
    <div class="mv-fig zoomview"><div class="mv-zoom"></div></div>
    <div class="seg mv-layers">${[['pickel', 'Pickel'], ['roetung', 'Rötung'], ['haeufig', 'Häufigkeit']].map(([k, l]) =>
      `<button data-mv-layer="${k}" class="${k === layer ? 'on' : ''}">${l}</button>`).join('')}</div>
    <p class="hint mv-info"></p>
    ${maps.length > 1 ? `<input type="range" class="mv-range" min="0" max="${maps.length - 1}" value="${idx}" aria-label="Tag">
    <div class="mv-range-labels"><span>${fmtDayShort(maps[0].date)}</span><span>${fmtDayShort(maps.at(-1).date)}</span></div>` : ''}`;
  document.body.appendChild(v);
  document.body.classList.add('no-scroll');
  const draw = async () => {
    const m = maps[idx];
    v.querySelector('.mv-title').textContent = `${fmtDay(m.date)} · ${SLOT_LABEL[m.slot]}`;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(m.blob);
    const pimples = await an.loadPimples();
    let fig, info;
    if (layer === 'pickel') {
      const { active, marks } = an.pimplesAt(pimples, m.date, m.slot);
      fig = mapFigure(url, { active, marks });
      info = `${active.length} Pickel und ${marks.length} Pickelmale an diesem Tag. Gestrichelt: Pickelmal. Mit zwei Fingern zoomen, doppelt tippen = vergrößern.`;
    } else if (layer === 'roetung') {
      const delta = an.rednessDelta(all, m);
      if (!delta) {
        fig = mapFigure(url);
        info = 'Noch kein Grundton – dafür braucht es mindestens 4 frühere Karten zur selben Tageszeit.';
      } else {
        // 3.9.1: weiche Farbebene statt Rechtecke; Verschiebung des ganzen Gesichts (meist Lichtfarbe) herausgerechnet
        const areas = an.rednessAreas(delta);
        fig = mapFigure(url, { overlay: heatURL(delta.local) });
        info = `Rot = röter als dein Grundton, Blau = blasser – jeweils im Vergleich zum Rest des Gesichts.${shiftText(delta.shift)}${areas.length ? ` ${areas.length} größere gerötete Fläche${areas.length > 1 ? 'n' : ''}.` : ''}`;
      }
    } else {
      const recent = pimples.filter((p) => !p.deleted && p.kind !== 'mal' && p.firstDate <= m.date && dayDiff(p.firstDate, m.date) < 30);
      fig = mapFigure(url, { overlay: densityURL(recent) });
      info = `${recent.length} Pickel in den 30 Tagen bis zu diesem Tag. Je kräftiger, desto häufiger.`;
    }
    v.querySelector('.mv-zoom').innerHTML = fig;
    v.querySelector('.mv-info').textContent = info;
  };
  const me = await import('./mapedit.js');
  me.blockPageZoom(true);
  me.attachViewerZoom(v.querySelector('.mv-fig'), v.querySelector('.mv-zoom'));
  const close = () => { if (url) URL.revokeObjectURL(url); v.remove(); document.body.classList.remove('no-scroll'); me.blockPageZoom(false); };
  v.addEventListener('click', (e) => {
    if (e.target.closest('[data-mv="close"]')) { close(); return; }
    const l = e.target.closest('[data-mv-layer]');
    if (l) {
      layer = l.dataset.mvLayer;
      v.querySelectorAll('[data-mv-layer]').forEach((b) => b.classList.toggle('on', b === l));
      draw();
    }
  });
  v.querySelector('.mv-range')?.addEventListener('input', (e) => { idx = Number(e.target.value); draw(); });
  draw();
}

// ---------------------------------------------------------------------------
// AUSWERTUNG – 3.9.2: in vier Bereiche gegliedert (Pickel, Einflüsse, Rötung, Reizung), weniger Text,
// Einzelheiten zum Aufklappen, keine Quellenangaben
// ---------------------------------------------------------------------------
// 3.9.10: je Bereich eine Grundlage – Pickel (Markierungen), Rötung (Farbe der Karten)
const AN_TABS = { pickel: 'Pickel', roetung: 'Rötung' };
const AN_TABS_OLD = { einfluss: 'pickel', reizung: 'roetung' };
actions['an-tab'] = (el) => { state.anTab = el.dataset.v; render({ keepScroll: false }); };
const STRONG_TAG = { 'Retinoid': 'Retinoid', 'Säure (BHA)': 'Salicylsäure', 'Fruchtsäure (AHA)': 'Fruchtsäure', 'Benzoylperoxid': 'Benzoylperoxid', 'Azelainsäure': 'Azelainsäure', Rasur: 'Rasur' };
const LEGEND = '<p class="legend"><b>Tendenz</b> = erster Hinweis · <b>belastbar</b> = ab 4 Wochen Daten · Zusammenhänge, keine Beweise</p>';

// Einflüsse: Zeitfenster je Faktor (lang für die Einzelheiten, kurz für die Hauptzeile)
const INF_WIN = {
  // 3.9.1: Rasur, Sport und Zucker zählen für den Tag (Morgenfoto bis Abendfoto)
  tag: {
    rasur: { morgen: 'Am selben Tag (bis zum Abendfoto)', later: 'In den 1½ Tagen danach' },
    sport: { morgen: 'Am selben Tag (bis zum Abendfoto)', later: 'In den 1½ Tagen danach' },
    zucker: { morgen: 'Am selben Tag (bis zum Abendfoto)', later: 'In den 1½ Tagen danach' },
  },
  pflege: { morgen: 'Morgens benutzt → bis zum Abendfoto', abend: 'Abends benutzt → über Nacht', later: 'In den 1½ Tagen danach' },
};
const INF_SHORT = {
  tag: { morgen: 'am selben Tag', later: 'in den 1½ Tagen danach' },
  pflege: { morgen: 'wenn morgens benutzt (bis abends)', abend: 'wenn abends benutzt (über Nacht)', later: 'in den 1½ Tagen danach' },
};
function infPct(r) { return r >= 1 ? `${Math.round((r - 1) * 100)} % mehr` : `${Math.round((1 - r) * 100)} % weniger`; }
function infSigned(r) { return r >= 1 ? `+${Math.round((r - 1) * 100)} %` : `−${Math.round((1 - r) * 100)} %`; }
function infLine(label, x) {
  if (!x) return '';
  const sig = x.verdict === 'mehr' || x.verdict === 'weniger';
  const txt = sig ? `${infPct(x.rr)} neue Pickel` : x.verdict === 'kaum' ? 'kein Einfluss erkennbar' : 'noch unklar';
  return `<div class="infl ${sig ? `sig ${x.verdict}` : ''}"><span>${esc(label)}</span><b>${txt}</b></div>
    <div class="reason">wahrscheinlich ${infSigned(x.lo)} bis ${infSigned(x.hi)}</div>`;
}
// 3.11.0: Abheilen – Tage-Text („1,5 Tage schneller“)
function healDays(d) {
  const v = Math.abs(d);
  const n = v < 0.95 ? fmtNum(v, 1) : fmtNum(v, v < 9.95 ? 1 : 0);
  return `${n} ${n === '1' || n === '1,0' ? 'Tag' : 'Tage'} ${d >= 0 ? 'schneller' : 'langsamer'}`;
}
function healLine(v) {
  if (!v) return '';
  const sig = v.verdict === 'schneller' || v.verdict === 'langsamer';
  const txt = sig ? (v.days != null ? `etwa ${healDays(v.days)}` : v.verdict) : v.verdict === 'kaum' ? 'kein Einfluss erkennbar' : 'noch unklar';
  const range = v.dLo != null ? `wahrscheinlich ${healDays(v.dLo)} bis ${healDays(v.dHi)}` : '';
  return `<div class="infl ${sig ? `sig ${v.verdict === 'langsamer' ? 'mehr' : 'weniger'}` : ''}"><span>Bis abgeheilt</span><b>${txt}</b></div>${range ? `<div class="reason">${range}</div>` : ''}`;
}

async function influenceHtml(rep, photos, products) {
  const { influenceReport, MIN_INTERVALS } = await import('./influence.js');
  const { healingReport } = await import('./healing.js');
  const kn = await import('./knowledge.js');
  const L = rep.lists;
  const suggestions = (await import('./analysis.js')).suggestionsForAnalysis(await db.getAll('suggestions'), state.settings);
  const inf = influenceReport({ sessions: L.sessions, days: L.days, photos, pimples: L.pimples, suggestions, products, maps: L.maps, settings: state.settings });
  // Abheilen: mit allen Einträgen (auch Zinksalbe/Patches mit ihren Stellen)
  const allSessions = await db.getAll('sessions');
  const heal = healingReport({ pimples: L.pimples, sessions: allSessions, products, maps: L.maps, days: L.days, suggestions });
  const span = Math.max(inf.span || 0, heal.span || 0);
  let h = `<section class="card"><div class="card-head"><div class="card-title">Was mit Pickeln zusammenhängt</div>
    <div class="card-sub">${span ? `${span} Tage` : ''}</div></div>`;
  if (inf.status === 'wenig') {
    h += `<p class="hint">Neue Pickel: noch zu wenig Daten – ${inf.nIntervals} von ${MIN_INTERVALS} Zeiträumen zwischen zwei Fotoserien.</p>`;
  }
  if (inf.pending) h += `<p class="hint small">${inf.pending} Fotoserie${inf.pending === 1 ? ' zählt' : 'n zählen'} erst, wenn die Vorschläge dort geprüft sind.</p>`;

  // 3.11.0: je Produkt/Gewohnheit beide Fragen – weniger neue Pickel? schneller abgeheilt?
  const items = new Map();
  const wholeUsed = new Set();
  for (const ses of allSessions) for (const e of ses.products || []) if (e.whole) wholeUsed.add(e.id);
  const get = (x) => {
    if (!items.has(x.id)) items.set(x.id, { id: x.id, label: x.label, kind: x.kind, product: x.product || null });
    const it = items.get(x.id);
    if (x.kind === 'spot') it.kind = 'spot';
    // 3.13.0: Zinksalbe, die auch auf dem ganzen Gesicht verteilt wurde, zählt für neue Pickel
    if (String(it.id).startsWith('p:') && wholeUsed.has(String(it.id).slice(2))) it.face = true;
    return it;
  };
  if (inf.status !== 'wenig') {
    for (const r of inf.rows) get(r).inf = r;
    for (const x of inf.skipped) get(x).infSkip = x;
  }
  for (const r of heal.rows) get(r).heal = r;
  for (const x of heal.skipped) get(x).healSkip = x;

  const firstUseMap = kn.firstUse(allSessions);
  const lastDate = L.maps.map((m) => m.date).sort().at(-1);
  const done = [], open = [];
  const openKey = (kind, label) => `${kind === 'tag' ? 1 : 0}${label}`;
  for (const it of items.values()) {
    const r = it.inf, hr = it.heal;
    const kind = it.kind === 'tag' ? 'tag' : 'pflege';
    const win = kind === 'tag' ? INF_WIN.tag[it.id] : INF_WIN.pflege;
    const wins = r ? ['morgen', 'abend', 'later'].filter((w) => r[w]) : [];
    const sigW = wins.filter((w) => r[w].verdict === 'mehr' || r[w].verdict === 'weniger');
    const healSig = hr && (hr.heal.verdict === 'schneller' || hr.heal.verdict === 'langsamer');
    const st = [r?.status, hr?.status].filter(Boolean);
    const best = st.includes('belastbar') ? 'belastbar' : st.length ? 'Tendenz' : null;
    const evaluated = (r ? 1 : 0) + (hr ? 1 : 0);
    const allKaum = evaluated > 0 && !sigW.length && !healSig
      && (!r || wins.every((w) => r[w].verdict === 'kaum')) && (!hr || hr.heal.verdict === 'kaum');
    const badge = best ? statusBadge(best) : `<span class="muted small">${allKaum ? 'kein Einfluss' : 'noch offen'}</span>`;
    const main = sigW.map((w) => `<div class="infl-main ${r[w].verdict}">${r[w].verdict === 'weniger' ? 'weniger' : 'mehr'} neue Pickel ${esc(INF_SHORT[kind][w])}</div>`).join('')
      + (healSig ? `<div class="infl-main ${hr.heal.verdict === 'schneller' ? 'weniger' : 'mehr'}">heilen ${hr.heal.days != null ? `etwa ${healDays(hr.heal.days)}` : hr.heal.verdict} ab</div>` : '');
    // aufgeklappt: beide Fragen mit Bereich bzw. Grund
    let body = '';
    const neuTitle = it.kind === 'reinigung' ? 'Neue Pickel (statt nur Wasser)' : 'Neue Pickel';
    if (it.kind !== 'spot' || it.face) {
      body += `<div class="sub-title">${neuTitle}</div>`;
      if (r) body += wins.map((w) => infLine(win[w], r[w])).join('');
      else body += `<div class="reason">${esc(it.infSkip?.why || (inf.status === 'wenig' ? 'noch zu wenig Daten' : 'noch nicht auswertbar'))}</div>`;
    }
    body += `<div class="sub-title">Abheilen</div>`;
    body += hr ? healLine(hr.heal) : `<div class="reason">${esc(it.healSkip?.why || 'noch nicht benutzt, während Pickel abheilten')}</div>`;
    const notes = [];
    if (r?.together || hr?.together) notes.push('fast immer zusammen benutzt – einzeln nicht trennbar');
    const retinoid = it.product?.ingredients?.some((i) => activeGroup(i.name) === 'Retinoid');
    const first = it.product && firstUseMap.get(it.product.id);
    if (retinoid && first && lastDate && dayDiff(first, lastDate) <= 42 && sigW.some((w) => r[w].verdict === 'mehr')) {
      notes.push(`Retinoid erst seit ${dayDiff(first, lastDate)} Tagen – in den ersten Wochen kann es erst schlechter werden`);
    }
    if (r) notes.push(`neue Pickel: ${r.kind === 'tag' ? 'an' : 'benutzt in'} ${r.nExp} Zeiträumen, ohne in ${r.nNot}`);
    if (hr) notes.push(`abheilen: ${hr.nExp} Pickel ${it.kind === 'spot' ? 'behandelt' : 'mit'}, ${hr.nNot} ${it.kind === 'spot' ? 'unbehandelt' : 'ohne'}`);
    if (notes.length) body += `<div class="reason" style="margin-top:8px">${notes.join(' · ')}</div>`;
    const row = `<details class="fold res-row"><summary><div class="res-main one"><span>${esc(it.label)}</span>${badge}</div>${main}</summary>
      <div class="fold-body">${body}</div></details>`;
    if (best || allKaum) done.push(row);
    else open.push({ key: openKey(it.kind, it.label), html: row });
  }
  open.sort((a, b) => a.key.localeCompare(b.key, 'de'));
  h += done.join('') + open.map((o) => o.html).join('');
  if (!items.size && inf.status !== 'wenig') h += `<p class="hint">Noch keine Produkte eingetragen.</p>`;
  h += `<details class="fold"><summary class="small muted">So wird gerechnet</summary><div class="fold-body hint small">
    <b>Neue Pickel:</b> Gezählt werden die neu markierten Pickel je Fotoserie, getrennt nach Tag (Morgen- bis Abendfoto) und Nacht. Morgenpflege, Rasur, Sport und Zucker zählen für den Tag, die Abendpflege für die Nacht. Alles wird gemeinsam betrachtet; ein allgemeiner Trend wird herausgerechnet. Die erste geprüfte Serie ist der Ausgangsstand. Fehlende Einträge gelten als unbekannt, nicht als „nichts“. Auswertbar ist ein Produkt, wenn es morgens oder abends mindestens 3 Zeiträume mit und 3 ohne gibt. Zinksalbe zählt hier nur, wenn sie auf dem ganzen Gesicht verteilt wurde; Patches gar nicht.<br><br>
    <b>Abheilen:</b> Jeder Pickel wird Tag für Tag verfolgt, bis er als abgeheilt markiert ist; noch nicht abgeheilte zählen bis zur letzten Fotoserie mit. Verglichen wird die Chance, an einem Tag abzuheilen, je nachdem, was am Tag davor oder am selben Tag benutzt wurde – Zinksalbe und Patches nur, wenn ihre Stelle auf dem Pickel liegt oder die Zinksalbe auf dem ganzen Gesicht verteilt wurde. Das Alter des Pickels wird berücksichtigt. Die Tage sind grob aus der mittleren Abheildauer umgerechnet. Gerechnet wird ab ${HEAL_TOTAL_TXT} abgeheilten Pickeln und je Produkt 3 Abheilungen mit und 3 ohne. Große Pickel heilen von sich aus langsamer – das wird über „Großer Pickel“ berücksichtigt (Pickel ohne Größenangabe zählen als unbekannt). Wird jeder große Pickel behandelt, fehlt bei den großen der Vergleich.</div></details>`;
  h += LEGEND + `</section>`;
  return h;
}
const HEAL_TOTAL_TXT = '8';

function statusBadge(st) {
  return `<span class="status ${st === 'belastbar' ? 'firm' : 'trend'}">${st === 'belastbar' ? 'belastbar' : 'Tendenz'}</span>`;
}
function pctText(r, more, less) {
  const v = Math.abs(r.pct);
  if (v < 0.5) return r.refKind === 'weeks' ? 'praktisch unverändert seit 4 Wochen' : `praktisch unverändert seit dem Anfang (${r.refRange})`;
  if (r.lo <= 0 && r.hi >= 0) return r.refKind === 'weeks' ? 'kein deutlicher Unterschied zu vor 4 Wochen' : `kein deutlicher Unterschied zum Anfang (${r.refRange})`;
  const ref = r.refKind === 'weeks' ? 'als vor 4 Wochen' : `als am Anfang (${r.refRange})`;
  return `${fmtNum(v, 0)} % ${r.pct < 0 ? less : more} ${ref}`;
}
function signed(x) {
  const r = Math.round(x);
  return r === 0 ? '0' : `${r < 0 ? '−' : '+'}${Math.abs(r)}`;
}
function rangeText(r) {
  const lo = Math.min(r.lo, r.hi), hi = Math.max(r.lo, r.hi);
  return `wahrscheinlich ${signed(lo)} bis ${signed(hi)} %`;
}
const tile = (big, label, extra = '') => `<div class="tile"><b>${big}</b><span>${label}</span>${extra}</div>`;

VIEWS.auswertung = async () => {
  const an = await import('./analysis.js');
  const kn = await import('./knowledge.js');
  // Fehlende Karten im Hintergrund nachrechnen
  const [photos, mapsRaw] = await Promise.all([db.getAll('photos'), db.getAll('maps')]);
  const sessionsWithPhotos = new Map();
  for (const p of photos) sessionsWithPhotos.set(p.sessionId, (sessionsWithPhotos.get(p.sessionId) || []).concat(p.id));
  const mapBy = new Map(mapsRaw.map((m) => [m.sessionId, m]));
  const todo = [...sessionsWithPhotos.entries()].filter(([s, ids]) => {
    const m = mapBy.get(s);
    return !m || m.version !== MAP_VERSION || m.sig !== [...ids].sort().join(',');
  }).map(([s]) => s);
  const next = todo.find((x) => !MAP_FAILED.has(x));
  if (next) kickMap(next);

  const tab = AN_TABS[state.anTab] ? state.anTab : 'pickel';
  const rep = await an.computeReport();
  const [products, sessionsAll] = await Promise.all([db.getAll('products'), db.getAll('sessions')]);
  const sessions = an.faceSessions(sessionsAll, new Map(products.map((p) => [p.id, p]))); // 3.10.0: ohne Zinksalbe/Patches

  let h = `<h1 class="page-title">Auswertung</h1>
    <div class="seg big an-tabs">${Object.entries(AN_TABS).map(([k, l]) => `<button data-action="an-tab" data-v="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (todo.length) h += `<div class="banner">Noch ${todo.length} Gesichtskarte${todo.length > 1 ? 'n' : ''} in Arbeit – die Zahlen ergänzen sich gleich.</div>`;
  const P = rep.pimples;

  const productsById = new Map(products.map((p) => [p.id, p]));
  const firstUseMap = kn.firstUse(sessionsAll);
  const when = (date, slot) => `${fmtDayShort(date)} ${SLOT_LABEL[slot] || ''}`;

  // ---- Pickel: Stand, was mit neuen Pickeln zusammenhängt, auffällige Fotoserien ----
  if (tab === 'pickel') {
    h += `<section class="card"><div class="card-head"><div class="card-title">Pickel</div><div class="card-sub">${P.total} markiert</div></div>`;
    if (!P.total) h += `<p class="hint">Noch keine Pickel markiert. Unter „Heute“ die Gesichtskarte antippen und ein Symbol auf die Stelle ziehen.</p>`;
    else {
      h += `<div class="tiles">
        ${tile(P.active, 'gerade aktiv')}
        ${tile(P.lastWeek, 'neu in 7 Tagen', P.before != null ? `<small>sonst ${fmtNum(P.before)} pro Woche</small>` : '')}
        ${tile(P.heal ? `${fmtNum(P.heal.mean)} Tage` : '–', 'bis abgeheilt', P.heal ? `<small>${fmtNum(P.heal.lo)}–${fmtNum(P.heal.hi)} Tage · ${statusBadge(P.heal.status)}</small>` : '<small>noch keiner abgeheilt</small>')}
        ${tile(P.fade ? `${fmtNum(P.fade.mean)} Tage` : '–', 'bis Mal verblasst', P.fade ? `<small>${fmtNum(P.fade.lo)}–${fmtNum(P.fade.hi)} Tage · ${statusBadge(P.fade.status)}</small>` : '<small>noch keins verblasst</small>')}
      </div>`;
      const zs = Object.entries(P.zones).sort((a, b) => b[1] - a[1]);
      if (zs.length) {
        const mx = zs[0][1];
        h += `<div class="sub-title">Wo am häufigsten</div><div class="zbars">${zs.map(([z, n]) => `<div class="zbar"><span>${esc(ZONE_LABELS[z])}</span><i><em style="width:${Math.max(4, n / mx * 100)}%"></em></i><b>${n}</b></div>`).join('')}</div>`;
      }
      const mk = Object.entries(P.marks);
      h += `<div class="sub-title">Pickelmale sichtbar</div><p class="hint" style="margin:0">${mk.length ? mk.map(([t, n]) => `${n} ${esc(t)}`).join(' · ') : 'keine'}</p>`;
    }
    h += `</section>`;

    h += await influenceHtml(rep, photos, products);

    const S = rep.strong;
    h += `<section class="card"><div class="card-head"><div class="card-title">Mehr neue Pickel als üblich</div><div class="card-sub">letzte 4 Wochen</div></div>`;
    if (!S.flares.length) h += `<p class="hint">Keine Fotoserie mit deutlich mehr neuen Pickeln.</p>`;
    else h += S.flares.map((ev) => {
      const a = ev.assessment;
      const labels = [...ev.strong.map((g) => `${STRONG_TAG[g.group] || g.label}${g.products.some((p) => isNewProd(ev, p)) ? ' (neu)' : ''}`), ...newOnly(ev).map((x) => `${x.name} (neu)`)];
      let note = '';
      if (a?.kind === 'reizung') note = `Haut gereizt${labels.length ? ` · davor: ${labels.join(', ')}` : ''}`;
      else if (a?.kind === 'anfang') note = `${a.group} erst seit ${a.days} Tag${a.days === 1 ? '' : 'en'} – Anfangsverschlechterung möglich`;
      else if (labels.length) note = `davor: ${labels.join(', ')}`;
      return `<div class="res-row"><div class="res-main one"><span>${esc(when(ev.date, ev.slot))}</span><b>${ev.n} neu · üblich ~${fmtNum(ev.expected)}</b></div>
        ${note ? `<div class="reason">${esc(note)}</div>` : ''}</div>`;
    }).join('');
    h += `</section>`;
  }

  // ---- Rötung: Verlauf je Bereich, Fotoserien röter als üblich ----
  if (tab === 'roetung') {
    h += `<section class="card"><div class="card-head"><div class="card-title">Rötung im Verlauf</div><div class="card-sub">Morgenfotos</div></div>`;
    if (!rep.nMornings) h += `<p class="hint">Noch keine Morgenkarte – gemessen wird morgens, weil die Haut dann am ruhigsten ist.</p>`;
    else {
      h += Object.entries(rep.redness).map(([z, r]) => {
        if (r.status === 'wenig') return `<div class="res-row"><div class="res-main one"><span>${esc(ZONE_LABELS[z])}</span><span class="muted small">noch ${r.have} von ${r.need} Karten</span></div></div>`;
        const clear = Math.abs(r.pct) >= 0.5 && !(r.lo <= 0 && r.hi >= 0);
        const weeks = r.refKind === 'weeks';
        if (!clear) return `<div class="res-row"><div class="res-main one"><span>${esc(ZONE_LABELS[z])}</span><span class="muted">–</span></div><div class="reason">kein deutlicher Unterschied ${weeks ? 'zu vor 4 Wochen' : `zum Anfang (${r.refRange})`}</div></div>`;
        const ref = weeks ? 'vor 4 Wochen' : `am Anfang (${r.refRange})`;
        return `<div class="res-row"><div class="res-main one"><span>${esc(ZONE_LABELS[z])}</span><span class="val">${statusBadge(r.status)} <b>${r.pct > 0 ? '+' : '−'}${fmtNum(Math.abs(r.pct), 0)} %</b></span></div>
          <div class="reason">${r.pct > 0 ? 'röter' : 'weniger rot'} als ${ref} · ${rangeText(r)}</div></div>`;
      }).join('');
      h += LEGEND;
    }
    h += `</section>`;
    if (rep.rosacea) {
      h += `<div class="banner warm"><strong>Nase und Wangen seit Wochen röter</strong>Dauerhafte Rötung dort und sichtbare Äderchen können auf Rosazea hindeuten – lass das hautärztlich anschauen.</div>`;
    }

    h += `<section class="card"><div class="card-head"><div class="card-title">Röter als üblich</div><div class="card-sub">letzte 14 Tage</div></div>`;
    if (!rep.events.length) h += `<p class="hint">Keine Rötung deutlich über dem Grundton${rep.nMaps < 5 ? ' – der Grundton braucht noch ein paar Karten' : ''}.</p>`;
    else h += rep.events.map((ev) => {
      const zs = [...ev.zones].sort((a, b) => b.pct - a.pct);
      const irr = an.irritantsBefore(ev.map, { days: rep.lists.days, sessions, productsById, firstUseMap });
      return `<div class="res-row"><div class="res-main"><span>${esc(when(ev.map.date, ev.map.slot))}</span><b>${zs.map((z) => `${esc(ZONE_LABELS[z.zone])} +${fmtNum(z.pct, 0)} %`).join(', ')}</b></div>
        ${irr.length ? `<div class="reason">davor: ${esc(irr.join(', '))}</div>` : ''}</div>`;
    }).join('');
    h += `</section>`;
  }

  return h;
};


// ---------------------------------------------------------------------------
// VERLAUF
// ---------------------------------------------------------------------------
VIEWS.verlauf = async () => {
  const [sessions, days, photos] = await Promise.all(
    ['sessions', 'days', 'photos'].map((s) => db.getAll(s)));
  const dates = [...new Set([...sessions.map((s) => s.date), ...days.map((d) => d.date),
    ...photos.map((p) => p.date)])].sort().reverse();
  let h = `<h1 class="page-title">Verlauf</h1>`;
  if (!dates.length) {
    return h + `<div class="card empty-state"><div class="big">Noch keine Einträge</div>Unter „Heute“ geht's los.</div>`;
  }
  const dayBy = new Map(days.map((d) => [d.date, d]));
  const pick = (date, slot) => {
    const ps = photos.filter((p) => p.date === date && p.slot === slot);
    return ps.find((p) => p.angle === 'vorne') || ps[0] || null;
  };
  for (const date of dates.slice(0, state.histLimit)) {
    const d = dayBy.get(date) || {};
    const ses = sessions.filter((s) => s.date === date);
    const nProd = ses.reduce((n, s) => n + (s.products?.length || 0), 0);
    const nPhotos = photos.filter((p) => p.date === date).length;
    const facts = [
      d.zucker ? `Zucker ${d.zucker}` : null,
      d.sport === true ? 'Sport' : d.sport === false ? 'kein Sport' : null,
      d.rasur === true ? 'Rasur' : d.rasur === false ? 'keine Rasur' : null,
      nProd ? `${nProd}× Pflege` : null,
      nPhotos ? `${nPhotos} Fotos` : null,
    ].filter(Boolean).join(' · ');
    const pic = (slot) => {
      const p = pick(date, slot);
      return `<div class="pic">${p ? `<img src="${blobUrl(p.thumb || p.blob)}" alt="">` : slot === 'morgen' ? 'morgens' : 'abends'}</div>`;
    };
    h += `<button class="day-row" data-action="open-day" data-date="${date}">
      <div class="pics">${pic('morgen')}${pic('abend')}</div>
      <div class="info"><div class="date">${esc(fmtDay(date))}</div>
      <div class="facts">${esc(facts || 'keine Angaben')}</div></div><span class="muted">›</span></button>`;
  }
  if (dates.length > state.histLimit) h += `<button class="btn block" data-action="hist-more">Ältere anzeigen</button>`;
  return h;
};
actions['open-day'] = (el) => {
  state.date = el.dataset.date;
  state.autoDate = state.date === todayStr();
  state.tab = 'heute';
  render({ keepScroll: false });
};
actions['hist-more'] = () => { state.histLimit += 30; render(); };

// ---------------------------------------------------------------------------
// PRODUKTE
// ---------------------------------------------------------------------------
VIEWS.produkte = async () => {
  const [products, sessions] = await Promise.all([db.getAll('products'), db.getAll('sessions')]);
  const counts = countUsage(sessions);
  const list = sortProducts(products.filter((p) => !p.archived), counts);
  let h = `<h1 class="page-title">Produkte</h1>
    <div class="add-bar">
      <button class="btn primary" data-action="scan">Barcode scannen</button>
      <button class="btn" data-action="prod-search">Name suchen</button>
      <button class="btn" data-action="prod-new">Manuell anlegen</button>
    </div>`;
  if (!list.length) {
    return h + `<div class="card empty-state"><div class="big">Noch keine Produkte</div>
      Einmal pro Produkt den Barcode scannen. Findet die App es nicht, suchst du über den Namen. Fehlt die Inhaltsstoffliste, fotografierst du die Rückseite.</div>`;
  }
  if (list.length > 6) h += `<input class="input searchbar" type="search" placeholder="Suchen" data-input="prod-search" autocomplete="off">`;
  h += `<div class="card" style="padding-top:4px;padding-bottom:4px">${list.map((p) => {
    const ing = p.ingredients || [];
    const nW = ing.filter((i) => i.tags?.includes('wirkstoff')).length;
    const nD = ing.filter((i) => i.tags?.includes('duftstoff')).length;
    const nK = ing.filter((i) => i.tags?.includes('konservierer')).length;
    const sub = [p.brand, p.type, ing.length ? `${ing.length} Stoffe` : 'keine Inhaltsstoffe', counts.get(p.id) ? `${counts.get(p.id)}× benutzt` : null].filter(Boolean).join(' · ');
    return `<button class="prod-row" data-action="prod-open" data-id="${p.id}" data-search="${esc(`${p.name} ${p.brand || ''}`.toLowerCase())}">
      <span class="star ${p.favorite ? '' : 'off'}">★</span>
      <span class="main" style="flex:1;min-width:0"><span class="title" style="display:block;font-weight:600">${esc(p.name)}</span>
      <span class="sub" style="display:block;color:var(--ink-2);font-size:14px">${esc(sub)}</span>
      <span style="display:flex;gap:4px;margin-top:4px;flex-wrap:wrap">
        ${nW ? `<span class="badge wirkstoff">${nW} Wirkstoff${nW > 1 ? 'e' : ''}</span>` : ''}
        ${nD ? `<span class="badge duftstoff">${nD} Duftstoff${nD > 1 ? 'e' : ''}</span>` : ''}
        ${nK ? `<span class="badge konservierer">${nK} Konservierer</span>` : ''}
      </span></span><span class="muted">›</span></button>`;
  }).join('')}</div>`;
  return h;
};

inputs['prod-search'] = (el) => {
  const q = el.value.trim().toLowerCase();
  document.querySelectorAll('.prod-row').forEach((r) => { r.style.display = !q || r.dataset.search.includes(q) ? '' : 'none'; });
};
actions['prod-new'] = () => openProductEditor({});
actions['prod-open'] = async (el) => {
  const p = await db.get('products', el.dataset.id);
  if (p) openProductEditor(p);
};
actions.scan = () => openScanner();
actions['prod-search'] = () => openSearchFor({});

function ingredientPreview(text, conc, ctx = {}) {
  const list = parseIngredients(text, conc || {}, ctx);
  if (!list.length) return { html: '', list };
  const nW = list.filter((i) => i.tags.includes('wirkstoff'));
  const nD = list.filter((i) => i.tags.includes('duftstoff')).length;
  const nK = list.filter((i) => i.tags.includes('konservierer')).length;
  let html = `<div class="small muted">${list.length} Stoffe erkannt${nW.length ? ` · ${nW.length} Wirkstoff${nW.length > 1 ? 'e' : ''}` : ''}${nD ? ` · ${nD} Duftstoff${nD > 1 ? 'e' : ''}` : ''}${nK ? ` · ${nK} Konservierer` : ''}</div>
    <div class="ing-list">${list.map((i) => `<span class="ing ${i.tags.join(' ')}" title="${esc(i.raw)}">${esc(i.name)}${i.tags.map((t) => ` <span class="badge ${t}">${TAG_LABELS[t]}</span>`).join('')}</span>`).join('')}</div>`;
  if (nW.length) {
    html += `<h3>Konzentration (optional)</h3>${nW.map((i) => {
      const v = conc[i.key] ?? i.conc ?? '';
      return `<div class="field-row"><div class="label">${esc(i.name)}${i.group && i.group !== i.name ? ` <span class="muted small">${esc(i.group)}${i.minor ? ' · wohl nur wenig (pH-Regler), zählt nicht als Peeling' : ''}</span>` : ''}</div>
        <div class="row gap"><input class="input" style="width:90px;min-height:42px" inputmode="decimal" data-conc="${i.key}" value="${esc(v)}" placeholder="–"><span>%</span></div></div>`;
    }).join('')}`;
  }
  return { html, list };
}

let draftTimer = null;
function openProductEditor(prod, { notice = null } = {}) {
  const isNew = !prod.id;
  const p = {
    name: '', brand: '', barcode: '', type: '', ingredientsText: '', concentrations: {}, favorite: false, ...prod,
  };
  p.concentrations = { ...(p.concentrations || {}) };
  const el = openSheet(`
    <div class="sheet-head">
      <button class="linkbtn" data-pe="cancel">Abbrechen</button>
      <h2>${isNew ? 'Neues Produkt' : 'Produkt'}</h2>
      <button class="linkbtn" data-pe="save">Sichern</button>
    </div>
    ${notice ? `<div class="banner ${notice.warm ? 'warm' : ''}">${esc(notice.text)}</div>` : ''}
    <label class="field"><span>Name</span><input class="input" name="name" value="${esc(p.name)}" autocomplete="off" placeholder="z. B. Azelainsäure-Gel"></label>
    <label class="field"><span>Marke</span><input class="input" name="brand" value="${esc(p.brand)}" autocomplete="off"></label>
    <div class="field"><span>Produktart</span>
      <div class="chips" data-pe-type>${PRODUCT_TYPES.map((t) => `<button class="chip ${p.type === t ? 'on' : ''}" data-type="${t}">${t}</button>`).join('')}</div>
    </div>
    <div class="field"><span>Inhaltsstoffe</span>
      <div class="ocr-row">
        <button class="btn small primary" data-pe="livetext">Mit iPhone scannen</button>
        <label class="btn small photo-btn">Foto<input type="file" accept="image/*" capture="environment" data-photo="ing"></label>
        <label class="btn small photo-btn">Aus Fotos<input type="file" accept="image/*" data-photo="ing"></label>
      </div>
      <div class="livetext-help" hidden>
        <ol>
          <li>Ins Feld unten tippen, dann <b>noch einmal</b> hineintippen.</li>
          <li>Im Menü <b>„Text scannen“</b> wählen (Symbol: Rahmen mit Zeilen – evtl. erst auf „›“ tippen).</li>
          <li>Kamera auf die Liste halten, bis der Text markiert ist → <b>„Einfügen“</b>. Lange Listen in zwei Teilen.</li>
        </ol>
        <p class="small muted" style="margin:6px 0 0">Oder: Foto mit der Kamera-App machen, in „Fotos“ lange auf den Text drücken → „Alles auswählen“ → „Kopieren“ und hier einfügen. Dein Entwurf wird dabei gesichert.</p>
      </div>
      <p class="small muted ocr-note" style="margin:0 0 8px">„Foto“ nutzt die Texterkennung der App – „Mit iPhone scannen“ ist meist genauer.</p>
      <textarea class="input" name="ingredientsText" placeholder="z. B. Aqua, Glycerin, Niacinamide, …" autocomplete="off" autocorrect="off" spellcheck="false">${esc(p.ingredientsText)}</textarea>
    </div>
    <div class="ing-preview"></div>
    <label class="field" style="margin-top:16px"><span>Barcode</span><input class="input" name="barcode" inputmode="numeric" value="${esc(p.barcode)}" autocomplete="off"></label>
    <div class="switch-row"><div><span style="font-weight:600">Favorit</span><span class="sub">steht in der Pflege-Auswahl ganz oben</span></div>
      <label class="switch"><input type="checkbox" name="favorite" ${p.favorite ? 'checked' : ''}><span class="track"></span></label></div>
    <button class="btn block" data-pe="share" style="margin-top:14px">Für gemeinsame Liste kopieren</button>
    <p class="small muted" style="margin:6px 0 0">Kopiert Name, Marke, Barcode, Produktart und Inhaltsstoffe als Text – zum Einreichen für die gemeinsame Produktliste.</p>
    ${!isNew ? `<button class="btn ghost block" data-pe="delete" style="color:var(--warm);margin-top:18px">Produkt löschen</button>` : ''}
  `, { full: true, onClose: () => { draftHook = null; clearTimeout(draftTimer); lsSet(DRAFT_KEY, null); } });

  const q = (s) => el.querySelector(s);
  const ta = q('textarea[name=ingredientsText]');
  const preview = q('.ing-preview');
  const updatePreview = () => { preview.innerHTML = ingredientPreview(ta.value, p.concentrations, { type: p.type, name: q('input[name=name]').value }).html; };
  updatePreview();
  ta.addEventListener('input', updatePreview);
  q('input[name=name]').addEventListener('input', updatePreview);

  // 3.6: Entwurf sichern, damit nichts verloren geht, wenn iOS die App im Hintergrund neu lädt
  const fields = () => ({
    name: q('input[name=name]').value, brand: q('input[name=brand]').value, barcode: q('input[name=barcode]').value,
    type: p.type || '', ingredientsText: ta.value, concentrations: { ...p.concentrations }, favorite: q('input[name=favorite]').checked,
  });
  const initial = JSON.stringify(fields());
  const saveDraft = () => {
    clearTimeout(draftTimer);
    const f = fields();
    const changed = JSON.stringify(f) !== initial;
    const prefilled = isNew && (f.name.trim() || f.ingredientsText.trim() || f.barcode.trim());
    if (!changed && !prefilled) return;
    const { ingredients, ...base } = prod; // Liste wird beim Sichern neu gebildet
    lsSet(DRAFT_KEY, { at: Date.now(), prod: base, fields: f });
  };
  draftHook = saveDraft;
  const draftSoon = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400); };
  el.addEventListener('input', draftSoon);
  el.addEventListener('change', draftSoon);

  // 3.6: Steht das Produkt in der gemeinsamen Liste mit anderer Inhaltsstoffliste? → anbieten
  import('./shared.js').then(async (m) => {
    const x = await m.sharedMatch({ name: q('input[name=name]').value.trim(), brand: q('input[name=brand]').value.trim(), barcode: q('input[name=barcode]').value.trim() });
    if (!x || !x.inhaltsstoffe || x.inhaltsstoffe.trim() === ta.value.trim() || !el.isConnected) return;
    const n = parseIngredients(x.inhaltsstoffe).length;
    const box = document.createElement('div');
    box.className = 'banner';
    box.innerHTML = `<strong>In der gemeinsamen Liste</strong>Für „${esc(x.name)}“ gibt es dort eine geprüfte Inhaltsstoffliste (${n} Stoffe)${ta.value.trim() ? ', die von deiner abweicht' : ''}.
      <button class="btn primary block" data-pe="use-shared">Liste übernehmen</button>`;
    q('.sheet-head').after(box);
    box.querySelector('[data-pe="use-shared"]').addEventListener('click', (e) => {
      e.stopPropagation();
      const d = m.toDraft(x);
      ta.value = d.ingredientsText;
      for (const [k, v] of Object.entries(d.concentrations)) if (!p.concentrations[k]) p.concentrations[k] = v;
      if (!p.type && d.type) { p.type = d.type; el.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === p.type)); }
      if (!q('input[name=barcode]').value.trim() && d.barcode) q('input[name=barcode]').value = d.barcode;
      if (!q('input[name=brand]').value.trim() && d.brand) q('input[name=brand]').value = d.brand;
      updatePreview();
      saveDraft();
      box.remove();
      toast('Liste übernommen – zum Speichern „Sichern“ tippen');
    });
  }).catch((e) => console.warn(e));
  el.addEventListener('change', async (e) => {
    const inp = e.target.closest('input[data-photo="ing"]');
    if (!inp?.files?.[0]) return;
    const file = inp.files[0];
    inp.value = '';
    const { openIngredientScan } = await import('./textscan.js');
    const text = await openIngredientScan(file);
    if (!text) return;
    if (ta.value.trim() && ta.value.trim() !== text
      && !(await confirmDialog('Die vorhandene Liste durch die erkannte ersetzen?', { ok: 'Ersetzen' }))) return;
    ta.value = text;
    updatePreview();
    saveDraft();
    toast('Liste übernommen – kurz mit der Verpackung vergleichen');
  });
  el.addEventListener('input', (e) => {
    const c = e.target.closest('[data-conc]');
    if (c) p.concentrations[c.dataset.conc] = c.value.trim();
  });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-type]');
    if (t) {
      p.type = p.type === t.dataset.type ? '' : t.dataset.type;
      el.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === p.type));
      updatePreview();
      draftSoon();
      return;
    }
    const b = e.target.closest('[data-pe]');
    if (!b) return;
    const act = b.dataset.pe;
    if (act === 'livetext') {
      const help = q('.livetext-help');
      help.hidden = false;
      q('.ocr-note').hidden = true;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return;
    }
    if (act === 'share') {
      const { sharedText } = await import('./shared.js');
      const f = fields();
      if (!f.name.trim()) { toast('Bitte zuerst einen Namen eintragen'); return; }
      await copyText(sharedText([{ ...f, name: f.name.trim(), brand: f.brand.trim(), barcode: f.barcode.replace(/\s/g, ''), source: p.source }], APP_VERSION),
        { done: 'Kopiert', title: 'Für gemeinsame Liste' });
      return;
    }
    if (act === 'cancel') closeSheet();
    if (act === 'save') await saveProduct();
    if (act === 'delete') await deleteProduct();
  });

  async function saveProduct() {
    const name = q('input[name=name]').value.trim();
    if (!name) { toast('Bitte einen Namen eintragen'); q('input[name=name]').focus(); return; }
    const barcode = q('input[name=barcode]').value.replace(/\s/g, '');
    if (barcode) {
      const dup = (await db.getAllByIndex('products', 'barcode', barcode)).find((x) => x.id !== p.id && !x.archived);
      if (dup && !(await confirmDialog(`„${dup.name}“ hat schon diesen Barcode. Trotzdem speichern?`, { ok: 'Speichern' }))) return;
    }
    const text = ta.value.trim();
    const ctx = { type: p.type, name };
    const list0 = parseIngredients(text, {}, ctx);
    const conc = {};
    for (const i of list0) {
      if (!i.tags.includes('wirkstoff')) continue;
      const v = (p.concentrations[i.key] ?? i.conc ?? '').toString().trim();
      if (v) conc[i.key] = v;
    }
    const list = parseIngredients(text, conc, ctx);
    const now = Date.now();
    const rec = {
      ...prod,
      id: p.id || uid(),
      name,
      brand: q('input[name=brand]').value.trim(),
      barcode,
      type: p.type || '',
      ingredientsText: text,
      ingredients: list.map(({ raw, name: n, key, tags, group, minor }) => ({ raw, name: n, key, tags, group, ...(minor ? { minor } : {}) })),
      concentrations: conc,
      favorite: q('input[name=favorite]').checked,
      source: p.source || 'manuell',
      archived: false,
      createdAt: p.createdAt || now,
      updatedAt: now,
    };
    await db.put('products', rec);
    closeSheet();
    toast(isNew ? 'Produkt angelegt' : 'Gespeichert');
    render();
  }

  async function deleteProduct() {
    const sessions = await db.getAll('sessions');
    const used = countUsage(sessions).get(p.id) || 0;
    const msg = used
      ? `„${p.name}“ ausblenden? Es wurde ${used}× benutzt – diese Einträge bleiben erhalten.`
      : `„${p.name}“ löschen?`;
    if (!(await confirmDialog(msg, { ok: used ? 'Ausblenden' : 'Löschen', danger: true }))) return;
    if (used) await db.put('products', { ...prod, archived: true, updatedAt: Date.now() });
    else await db.del('products', p.id);
    closeSheet();
    render();
  }
}

async function openSearchFor({ barcode = '' } = {}) {
  const { openProductSearch } = await import('./textscan.js');
  openProductSearch({
    barcode,
    onPick: (data, notice) => openProductEditor(data, { notice }),
    onManual: () => openProductEditor(barcode ? { barcode } : {}, {
      notice: barcode ? { warm: true, text: 'Nicht in Open Beauty Facts. Name eintragen und die Liste fotografieren.' } : null,
    }),
  });
}

async function openScanner() {
  const { startScanner, lookupOpenBeautyFacts, validGtin } = await import('./barcode.js');
  const root = document.createElement('div');
  root.className = 'cam';
  root.innerHTML = `
    <video playsinline muted autoplay></video>
    <div class="scanbox"></div>
    <div class="top"><button class="close" data-s="close" aria-label="Schließen">✕</button>
      <div class="steps"><span class="step cur">Barcode scannen</span></div><div style="width:44px"></div></div>
    <div class="scan-foot">
      <div class="scan-status">Barcode in den Rahmen halten</div>
      <div class="row gap"><input class="input grow" inputmode="numeric" placeholder="oder Nummer eintippen" data-s-input>
        <button class="btn primary" data-s="manual">OK</button></div>
      <button class="btn ghost block" data-s="search" style="margin-top:10px;color:#fff;border-color:#666">Nach Namen suchen</button>
      <button class="btn ghost block" data-s="none" style="margin-top:8px;color:#fff;border-color:#666">Ohne Barcode anlegen</button>
    </div>`;
  document.body.appendChild(root);
  document.body.classList.add('no-scroll');
  const status = (t) => { root.querySelector('.scan-status').textContent = t; };
  let scanner = { stop() {} };
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    scanner.stop();
    root.remove();
    document.body.classList.remove('no-scroll');
  };

  async function handle(code) {
    scanner.stop();
    status(`${code} – suche …`);
    const same = await db.getAllByIndex('products', 'barcode', code);
    const existing = same.find((x) => !x.archived) || same[0];
    if (existing) {
      close();
      toast(existing.archived ? 'Ausgeblendetes Produkt wieder geöffnet' : 'Dieses Produkt ist schon angelegt');
      openProductEditor({ ...existing, archived: false });
      return;
    }
    try {
      const { sharedByBarcode, toDraft } = await import('./shared.js');
      const sh = await sharedByBarcode(code);
      if (sh) {
        close();
        openProductEditor(toDraft(sh), { notice: { text: 'Aus der gemeinsamen Produktliste übernommen. Kurz mit der Verpackung vergleichen.' } });
        return;
      }
    } catch (e) { console.warn(e); }
    let data = { barcode: code };
    let notice;
    try {
      const r = await lookupOpenBeautyFacts(code);
      if (r.found) {
        data = { ...data, name: r.name, brand: r.brand, ingredientsText: r.ingredientsText, type: r.type, source: 'Open Beauty Facts' };
        notice = r.ingredientsText
          ? { text: 'Aus Open Beauty Facts übernommen. Kurz mit der Verpackung vergleichen – die Datenbank wird von Freiwilligen gepflegt.' }
          : { warm: true, text: 'Produkt gefunden, aber ohne Inhaltsstoffliste. Bitte die Liste fotografieren.' };
      } else {
        close();
        openSearchFor({ barcode: code });
        return;
      }
    } catch (e) {
      console.warn(e);
      notice = { warm: true, text: 'Open Beauty Facts ist gerade nicht erreichbar. Name eintragen und die Liste fotografieren.' };
    }
    close();
    openProductEditor(data, { notice });
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    if (b.dataset.s === 'close') close();
    if (b.dataset.s === 'none') { close(); openProductEditor({}); }
    if (b.dataset.s === 'search') { close(); openSearchFor({}); }
    if (b.dataset.s === 'manual') {
      const v = root.querySelector('[data-s-input]').value.replace(/\D/g, '');
      if (!v) return;
      if (!validGtin(v) && v.length < 8) { status('Nummer zu kurz'); return; }
      handle(v);
    }
  });
  scanner = await startScanner(root.querySelector('video'), handle, () => status('Kein Kamerazugriff – Nummer eintippen'));
  if (closed) scanner.stop();
}

// ---------------------------------------------------------------------------
// EINSTELLUNGEN
// ---------------------------------------------------------------------------
const sw = (change, key, checked, label, sub = '') => `<div class="switch-row">
  <div><span style="font-weight:500">${label}</span>${sub ? `<span class="sub">${sub}</span>` : ''}</div>
  <label class="switch"><input type="checkbox" data-change="${change}" data-key="${key}" ${checked ? 'checked' : ''}><span class="track"></span></label></div>`;

VIEWS.einstellungen = async () => {
  if (state.devMenu) return devMenuHtml();
  const s = state.settings;
  const [lastBackup, photoCount] = await Promise.all([db.kvGet('lastBackupAt'), db.count('photos')]);
  let est = null;
  try { est = await navigator.storage?.estimate?.(); } catch {}
  try { state.persisted = await navigator.storage?.persisted?.(); } catch {}

  let h = await bannersHtml({ backup: false });
  h += `<h1 class="page-title">Einstellungen</h1>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">Fotos</div></div>
    ${ANGLE_ORDER.map((a) => sw('angle', a, s.angles[a], ANGLE_LABELS[a],
      { vorne: 'gerade in die Kamera', links: 'linke Gesichtsseite', rechts: 'rechte Gesichtsseite', unten: 'Kinn leicht angehoben', oben: 'Kinn leicht gesenkt' }[a])).join('')}
    ${sw('opt', 'autoShutter', s.autoShutter, 'Automatisch auslösen', 'sobald Winkel, Abstand und Licht passen')}
    <div class="field-row"><div class="label">Abstand</div><div class="seg">${Object.entries(DISTANCE_OPTIONS).map(([k, o]) =>
      `<button data-action="set-distance" data-v="${k}" class="${s.distance === k ? 'on' : ''}">${o.label}</button>`).join('')}</div></div>
    <div class="field-row"><div class="label">Kamera</div><div class="seg">${Object.entries(CAMERA_OPTIONS).map(([k, o]) =>
      `<button data-action="set-camera" data-v="${k}" class="${s.camera === k ? 'on' : ''}">${o.label}</button>`).join('')}</div></div>
    <p class="small muted" style="margin:6px 0 0">Hinten: schärfere Fotos mit Autofokus. Das Handy mit der Rückseite zum Gesicht halten, die App löst selbst aus. Umschalten geht auch bei der Aufnahme oben rechts.</p>
  </section>`;

  const detMod = await import('./detect.js');
  const cached = await detMod.modelCached();
  const st = await (await import('./suggest.js')).suggestionStats();
  const stRow = (label, o) => {
    const n = o.ja + o.anders + o.nein;
    return n ? `<div class="res-row"><div class="res-main one"><span>${label}</span><span>${fmtNum(o.ja / n * 100, 0)} % richtig</span></div>
      <div class="reason">${n} geprüft · ${o.anders} war etwas anderes · ${o.nein} war nichts</div></div>` : '';
  };
  const stHtml = stRow('Pickel-Vorschläge', st.pickel) + stRow('Pickelmal-Vorschläge', st.pickelmal);
  h += `<section class="card"><div class="card-head"><div class="card-title">Automatische Erkennung</div></div>
    ${sw('opt', 'detect', s.detect !== false, 'Pickel vorschlagen', 'nach jeder Fotoserie – du bestätigst oder korrigierst')}
    ${sw('opt', 'detectMarks', s.detectMarks !== false, 'Auch Pickelmale vorschlagen', 'nur wenn die App ziemlich sicher ist')}
    ${sw('opt', 'detectTiles', s.detectTiles !== false, 'Feinsuche in Ausschnitten', 'findet kleinere Pickel, dauert etwa 5-mal so lange')}
    <p class="small muted" style="margin:6px 0 0">Eigenes Startmodell „${detMod.DETECT_MODEL.name}“ (öffentliche Bilddaten, Pickel und Pickelmale). Es rechnet nur auf dem iPhone, die Fotos verlassen das Gerät nicht. ${cached ? 'Modell ist gespeichert.' : `Wird beim ersten Mal geladen (ca. ${detMod.DETECT_MODEL.mb} MB, besser im WLAN).`} Standardmäßig aus, bis das Modell genauer ist.</p>
    ${stHtml ? `<div class="sub-title">Bisher geprüft</div>${stHtml}` : ''}
  </section>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">Eingaben</div></div>
    ${Object.entries(INPUT_LABELS).map(([k, l]) => sw('input', k, s.inputs[k], l)).join('')}
  </section>`;

  const pb = state.pendingBackup;
  h += `<section class="card" id="backup-card"><div class="card-head"><div class="card-title">Datensicherung</div></div>
    <p class="hint">${lastBackup ? `Letztes Backup: ${fmtDateTime(lastBackup)}.` : 'Noch kein Backup.'} Die Backup-Datei enthält alle Fotos, Einträge und Produkte. Am besten in „Dateien“ (iCloud Drive) oder auf dem Computer sichern.</p>
    ${pb
      ? `<button class="btn primary block" data-action="backup-share">Backup sichern (${fmtBytes(pb.blob.size)})</button>
         <p class="small muted" style="margin:8px 0 0">Im Teilen-Menü „In Dateien sichern“ wählen.</p>`
      : `<button class="btn primary block" data-action="backup-build">Backup erstellen</button>`}
    <label class="btn block" style="margin-top:10px;position:relative">Backup wiederherstellen<input type="file" data-change="restore" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none"></label>
  </section>`;

  // 3.6: gemeinsame Produktliste
  const sh = await import('./shared.js');
  const [sharedList, allProducts] = await Promise.all([sh.loadShared(), db.getAll('products')]);
  const own = allProducts.filter((p) => !p.archived && p.name);
  const fresh = [];
  for (const p of own) if (!sh.sameAsShared(p, await sh.sharedMatch(p))) fresh.push(p);
  h += `<section class="card"><div class="card-head"><div class="card-title">Gemeinsame Produktliste</div><div class="card-sub">${sharedList.length} Produkte</div></div>
    <p class="small muted" style="margin:0 0 10px">Beim Scannen und in der Namenssuche wird zuerst diese Liste durchsucht. Eigene Produkte lassen sich hier kopieren und für die Liste einreichen; nach dem Eintragen findet die App sie ohne Update.</p>
    ${fresh.length
      ? `<button class="btn block" data-action="shared-copy">${fresh.length === 1 ? '1 eigenes Produkt kopieren' : `${fresh.length} eigene Produkte kopieren`}</button>
         <p class="small muted" style="margin:6px 0 0">Nur Produkte, die noch nicht genauso in der Liste stehen. Kopiert werden Name, Marke, Barcode, Produktart und Inhaltsstoffe – keine Fotos, kein Logbuch.</p>`
      : `<p class="hint" style="margin:0">${own.length ? 'Alle eigenen Produkte stehen bereits so in der Liste.' : 'Noch keine eigenen Produkte.'}</p>`}
  </section>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">Speicher</div></div>
    <dl class="kv">
      <dt>Belegt</dt><dd>${est ? fmtBytes(est.usage) : '–'}${est?.quota ? ` von ${fmtBytes(est.quota)}` : ''}</dd>
      <dt>Fotos</dt><dd>${photoCount}</dd>
      <dt>Dauerhaft</dt><dd>${state.persisted ? 'ja – iOS löscht nichts automatisch' : state.persisted === false ? 'nein' : 'unbekannt'}</dd>
    </dl>
    ${state.persisted === false ? `<button class="btn block small" style="margin-top:10px" data-action="persist">Dauerhaften Speicher anfordern</button>` : ''}
    <p class="small muted" style="margin:10px 0 0">Icon nie löschen und die Adresse nie ändern – sonst sind alle Daten weg.</p>
  </section>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">App</div></div>
    <dl class="kv"><dt>Version</dt><dd>${APP_VERSION}</dd></dl>
    <p class="small muted" style="margin:10px 0 0">Neue Versionen werden beim Start automatisch geladen.</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px"><button class="btn small" data-action="check-update">Nach Update suchen</button><button class="btn small" data-action="show-changes">Neuerungen</button></div>
  </section>
  <div style="text-align:center;margin:6px 0 24px"><button class="linkbtn small muted" data-action="dev-open">Entwicklermenü</button></div>`;
  return h;
};

// ---------------------------------------------------------------------------
// 3.9: Entwicklermenü – Testen, Protokoll, technische Angaben
// ---------------------------------------------------------------------------
async function devMenuHtml() {
  const s = state.settings;
  const modelInfo = await db.kvGet('modelInfo');
  let h = `<button class="linkbtn" data-action="dev-close" style="margin:4px 0 8px">‹ Einstellungen</button>
    <h1 class="page-title">Entwicklermenü</h1>`;
  h += `<section class="card"><div class="card-head"><div class="card-title">Aufnahme</div></div>
    ${sw('opt', 'showMetrics', s.showMetrics, 'Messwerte bei der Aufnahme zeigen', 'Abstand, Winkel, Licht, Schärfe, Kamera')}
    <button class="btn block" style="margin-top:12px" data-action="camtest">Kamera testen</button>
    <p class="small muted" style="margin:6px 0 0">Prüft, welche Fotogröße das iPhone liefert. Macht mit beiden Kameras ein paar Testfotos (ca. 1 Minute); sie werden nicht gespeichert.</p>
  </section>`;
  h += `<section class="card"><div class="card-head"><div class="card-title">Technik</div></div>
    <dl class="kv">
      <dt>Version</dt><dd>${APP_VERSION}</dd>
      <dt>Modus</dt><dd>${isStandalone() ? 'App (Home-Bildschirm)' : 'Browser'}</dd>
      <dt>Gesichtsmodell</dt><dd>${modelInfo?.error ? `Fehler: ${esc(modelInfo.error)}` : modelInfo?.source ? `${esc(modelInfo.source)}${modelInfo.delegate ? `, ${modelInfo.delegate}` : ''}` : 'noch nicht geladen'}</dd>
      <dt>Foto-Aufnahme</dt><dd>${typeof ImageCapture !== 'undefined' ? 'Kamerafoto (ImageCapture)' : 'Videobild (ImageCapture fehlt)'}</dd>
    </dl>
    <button class="btn block small" style="margin-top:10px" data-action="maps-rebuild">Gesichtskarten neu berechnen</button>
  </section>`;

  const dg = await import('./diag.js');
  const log = (await dg.entries()).slice().reverse();
  const KIND = { kamera: 'Kamera', foto: 'Foto', karte: 'Karte', erkennung: 'Erkennung' };
  h += `<section class="card"><div class="card-head"><div class="card-title">Protokoll</div><div class="card-sub">${log.length} Einträge</div></div>
    <p class="small muted" style="margin:0 0 8px">Was bei Fotos und Gesichtskarten passiert ist, mit Fehlern. Bleibt auf dem Gerät. Bei Problemen kopieren und zusammen mit der Fehlerbeschreibung weitergeben.</p>
    ${log.length ? `<div class="diaglog">${log.slice(0, 40).map((e) => `<div><span class="t">${esc(fmtDayShort(new Date(e.t).toISOString().slice(0, 10)))} ${fmtTime(e.t)}</span> <b>${esc(KIND[e.kind] || e.kind)}</b> ${esc(e.msg)}</div>`).join('')}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px"><button class="btn small" data-action="diag-copy">Kopieren</button><button class="btn small" data-action="diag-clear">Leeren</button></div>` : '<p class="hint">Noch keine Einträge.</p>'}
  </section>`;
  return h;
}
actions['dev-open'] = () => { state.devMenu = true; render({ keepScroll: false }); };
actions['dev-close'] = () => { state.devMenu = false; render({ keepScroll: false }); };

actions['diag-copy'] = async () => {
  const dg = await import('./diag.js');
  const list = await dg.entries();
  const text = `Skincare ${APP_VERSION} · ${navigator.userAgent}\n` + list.map((e) => `${new Date(e.t).toLocaleString('de-DE')} [${e.kind}] ${e.msg}`).join('\n');
  await copyText(text, { done: 'Protokoll kopiert', title: 'Protokoll' });
};
actions['shared-copy'] = async () => {
  const sh = await import('./shared.js');
  const fresh = [];
  for (const p of await db.getAll('products')) {
    if (p.archived || !p.name) continue;
    if (!sh.sameAsShared(p, await sh.sharedMatch(p))) fresh.push(p);
  }
  if (!fresh.length) { toast('Nichts Neues zum Kopieren'); return; }
  await copyText(sh.sharedText(fresh, APP_VERSION), { done: `${fresh.length} Produkt${fresh.length > 1 ? 'e' : ''} kopiert`, title: 'Für gemeinsame Liste' });
};
actions['diag-clear'] = async () => {
  const dg = await import('./diag.js');
  await dg.clear();
  render();
};

changes.angle = async (el) => {
  const s = state.settings;
  s.angles[el.dataset.key] = el.checked;
  if (!enabledAngles(s).length) {
    s.angles[el.dataset.key] = true;
    el.checked = true;
    toast('Mindestens ein Winkel muss an bleiben');
    return;
  }
  await saveSettings(s);
};
changes.input = async (el) => { state.settings.inputs[el.dataset.key] = el.checked; await saveSettings(state.settings); };
changes.opt = async (el) => { state.settings[el.dataset.key] = el.checked; await saveSettings(state.settings); };
actions['set-distance'] = async (el) => { state.settings.distance = el.dataset.v; await saveSettings(state.settings); render(); };
actions['set-camera'] = async (el) => { state.settings.camera = el.dataset.v; await saveSettings(state.settings); render(); };
actions.camtest = async () => { (await import('./camtest.js')).openCameraTest(); };
actions.persist = async () => {
  try { state.persisted = await navigator.storage.persist(); } catch {}
  toast(state.persisted ? 'Dauerhafter Speicher aktiv' : 'iOS hat abgelehnt – App vom Home-Bildschirm aus öffnen');
  render();
};
actions['check-update'] = async () => {
  if (!state.swReg) { toast('Updates nur in der installierten App'); return; }
  toast('Suche nach Updates …');
  try { await state.swReg.update(); } catch {}
  setTimeout(() => { if (!state.updateFound) toast('Kein Update gefunden'); }, 4000);
};

actions['maps-rebuild'] = async () => {
  if (!(await confirmDialog('Alle Gesichtskarten aus den Fotos neu berechnen? Markierte Pickel bleiben erhalten.', { ok: 'Neu berechnen' }))) return;
  const maps = await db.getAll('maps');
  for (const m of maps) await db.del('maps', m.sessionId);
  await db.kvSet('chromo', null);
  toast('Karten werden beim Öffnen neu berechnet');
  render();
};

actions['backup-build'] = async (el) => {
  el.disabled = true;
  el.textContent = 'Wird erstellt …';
  state.pendingBackup = await buildBackup();
  await render();
  toast('Backup bereit – jetzt sichern');
};
actions['backup-share'] = async () => {
  const pb = state.pendingBackup;
  if (!pb) return;
  const r = await shareOrDownload(pb.blob, pb.filename);
  if (r === 'aborted') return;
  await db.kvSet('lastBackupAt', Date.now());
  state.pendingBackup = null;
  toast(r === 'shared' ? 'Backup gesichert' : 'Backup heruntergeladen');
  render();
};
changes.restore = async (el) => {
  const file = el.files?.[0];
  el.value = '';
  if (!file) return;
  if (!(await confirmDialog(`„${file.name}“ wiederherstellen? Einträge mit gleicher Kennung werden überschrieben, nichts wird gelöscht.`, { ok: 'Wiederherstellen' }))) return;
  toast('Wird wiederhergestellt …', 60000);
  const r = await restoreBackup(file, (d, n) => toast(`Fotos ${d} von ${n} …`, 60000));
  state.settings = await loadSettings();
  toast(`Wiederhergestellt: ${r.photos} Fotos, ${r.sessions} Erfassungen, ${r.products} Produkte`, 4000);
  render();
};

boot();
