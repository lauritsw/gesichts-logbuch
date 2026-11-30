// Gesichts-Logbuch – Version 1
// Logbuch (Fotos, Pflege, Hautgefühl, Zucker, Sport, Rasur), Produkte mit Barcode,
// Live-Text-Inhaltsstoffe, Favoriten, Schalter, App-Modus, Backup. Noch ohne Erkennung.

import * as db from './db.js';
import {
  esc, uid, todayStr, addDays, fmtDay, fmtDayShort, fmtDateTime, fmtTime, fmtBytes,
  toast, openSheet, closeSheet, confirmDialog, makeThumb, blobUrl, swapUrlGeneration, isStandalone, median,
} from './util.js';
import { parseIngredients, TAG_LABELS } from './inci.js';
import {
  ANGLE_ORDER, ANGLE_LABELS, INPUT_LABELS, DISTANCE_OPTIONS, loadSettings, saveSettings, enabledAngles,
} from './settings.js';
import { buildBackup, shareOrDownload, restoreBackup } from './backup.js';
import { APP_VERSION } from './version.js';

const state = {
  tab: 'heute',
  date: todayStr(),
  slot: 'morgen',
  autoDate: true,
  autoSlot: true,
  settings: null,
  swReg: null,
  updateWaiting: null,
  applyingUpdate: false,
  pendingBackup: null,
  histLimit: 30,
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
const PRODUCT_TYPES = ['Reinigung', 'Serum', 'Creme', 'Sonnenschutz', 'Sonstiges'];
const FEEL_ART = ['Brennen', 'Stechen/Kribbeln', 'Jucken', 'Spannen', 'Trockenheit/Schuppen', 'Rötung nach dem Auftragen'];
const FEEL_STAERKE = ['leicht', 'mittel', 'stark'];
const FEEL_ZEIT = ['direkt nach dem Auftragen', 'einige Stunden später', 'den ganzen Tag'];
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

function autoSlotNow() {
  return new Date().getHours() < (state.settings?.slotSwitchHour ?? 14) ? 'morgen' : 'abend';
}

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
function lastAppliedProductId(sessions) {
  let best = null;
  for (const s of sessions) for (const e of s.products || []) if (!best || e.at > best.at) best = e;
  return best?.id || null;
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
  if (!(await db.kvGet('firstUse'))) await db.kvSet('firstUse', Date.now());
  registerSW();
  requestPersistence();
  bindEvents();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    let changed = false;
    if (state.autoDate && state.date !== todayStr()) { state.date = todayStr(); changed = true; }
    if (state.autoSlot && state.slot !== autoSlotNow()) { state.slot = autoSlotNow(); changed = true; }
    if (changed && state.tab === 'heute' && !document.querySelector('.sheet-wrap, .cam, .viewer')) render();
    state.swReg?.update().catch(() => {});
  });
  render();
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    state.swReg = reg;
    const offer = (w) => {
      if (w && navigator.serviceWorker.controller) {
        state.updateWaiting = w;
        if (state.tab === 'heute' || state.tab === 'einstellungen') render();
      }
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => { if (nw.state === 'installed') offer(nw); });
    });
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
  const y = window.scrollY;
  view.innerHTML = html;
  window.scrollTo(0, keepScroll ? y : 0);
  setTimeout(revokeOld, 1000);
}

actions.tab = (el) => {
  const t = el.dataset.tab;
  if (t === state.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  state.tab = t;
  render({ keepScroll: false });
};
actions['sheet-close'] = () => closeSheet();

// ---------------------------------------------------------------------------
// Banner
// ---------------------------------------------------------------------------
async function bannersHtml({ backup = true } = {}) {
  let h = '';
  if (state.updateWaiting) {
    h += `<div class="banner"><strong>Update bereit</strong>Neue Version geladen. Fotos und Einträge bleiben erhalten.
      <button class="btn primary block" data-action="apply-update">Jetzt neu starten</button></div>`;
  }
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
  const photoCount = backup ? await db.count('photos') : 0;
  if (photoCount > 0) {
    const last = await db.kvGet('lastBackupAt');
    const first = await db.kvGet('firstUse');
    const every = state.settings.backupReminderDays;
    const since = last ? Math.floor((Date.now() - last) / 86400000) : Math.floor((Date.now() - (first || Date.now())) / 86400000);
    if (since >= every) {
      h += `<div class="banner warm"><strong>Zeit für ein Backup</strong>
        ${last ? `Letztes Backup vor ${since} Tagen.` : 'Noch kein Backup gemacht.'} Wird das App-Icon gelöscht, sind alle Daten weg.
        <button class="btn primary block" data-action="backup-goto">Backup erstellen</button></div>`;
    }
  }
  return h;
}

actions['dismiss-install'] = async () => { await db.kvSet('dismissInstall', true); render(); };
actions['apply-update'] = () => {
  state.applyingUpdate = true;
  state.updateWaiting?.postMessage('SKIP_WAITING');
  setTimeout(() => location.reload(), 3000);
};
actions['backup-goto'] = async () => {
  state.tab = 'einstellungen';
  await render({ keepScroll: false });
  document.getElementById('backup-card')?.scrollIntoView({ block: 'start' });
};

// ---------------------------------------------------------------------------
// HEUTE
// ---------------------------------------------------------------------------
VIEWS.heute = async () => {
  const { date, slot, settings } = state;
  const today = todayStr();
  const angles = enabledAngles(settings);
  const [session, day, photos, feelings, products, sessions] = await Promise.all([
    getSession(date, slot), getDay(date), db.getAllByIndex('photos', 'session', sid(date, slot)),
    db.getAllByIndex('feelings', 'date', date), db.getAll('products'), db.getAll('sessions'),
  ]);
  const counts = countUsage(sessions);
  const prodById = new Map(products.map((p) => [p.id, p]));
  const active = sortProducts(products.filter((p) => !p.archived), counts);
  const prev = previousSlotSession(sessions, date, slot);

  let h = await bannersHtml();

  h += `<div class="daynav">
    <button class="iconbtn" data-action="day-prev" aria-label="Vorheriger Tag">‹</button>
    <h1>${esc(fmtDay(date))}</h1>
    <button class="iconbtn" data-action="day-next" aria-label="Nächster Tag" ${date >= today ? 'disabled' : ''}>›</button>
  </div>`;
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
      if (!applied.length && prev) {
        const names = prev.products.map((e) => prodById.get(e.id)?.name).filter(Boolean).join(', ');
        const label = prev.date === addDays(date, -1) ? 'Wie gestern' : `Wie am ${fmtDayShort(prev.date)}`;
        h += `<button class="btn block" data-action="prod-same" data-from="${prev.id}" style="margin-bottom:12px">
          ↺ ${label}<span class="muted small" style="font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:55%">${esc(names)}</span></button>`;
      }
      const shown = [...active];
      for (const e of applied) if (!shown.some((p) => p.id === e.id) && prodById.has(e.id)) shown.push(prodById.get(e.id));
      h += `<div class="chips">${shown.map((p) => {
        const n = order.get(p.id);
        return `<button class="chip ${n ? 'on' : ''}" data-action="prod-toggle" data-id="${p.id}">
          ${n ? `<span class="num">${n}</span>` : ''}${p.favorite ? '<span class="star">★</span>' : ''}${esc(p.name)}</button>`;
      }).join('')}</div>`;
      if (applied.length) h += `<div style="margin-top:10px"><button class="linkbtn" data-action="prod-reset">Auswahl leeren</button></div>`;
    }
    h += `</section>`;
  }

  // Hautgefühl
  if (settings.inputs.gefuehl) {
    const list = feelings.sort((a, b) => a.createdAt - b.createdAt);
    h += `<section class="card"><div class="card-head"><div class="card-title">Hautgefühl</div>
      <div class="card-sub">bei Bedarf</div></div>`;
    if (list.length) {
      h += `<ul class="list">${list.map((f) => `<li><div class="main">
          <div class="title">${esc(f.art)} · ${esc(f.staerke)}</div>
          <div class="sub">${esc(f.zeitpunkt)}${f.productId ? ` · ${esc(prodById.get(f.productId)?.name || 'Produkt gelöscht')}` : ''} · ${fmtTime(f.createdAt)}</div>
        </div><button class="x" data-action="feel-del" data-id="${f.id}" aria-label="Löschen">✕</button></li>`).join('')}</ul>`;
    }
    h += `<button class="btn block" data-action="feel-add" style="margin-top:${list.length ? 10 : 0}px">+ Hautgefühl eintragen</button></section>`;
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

actions['day-prev'] = () => { state.date = addDays(state.date, -1); state.autoDate = false; render(); };
actions['day-next'] = () => {
  if (state.date >= todayStr()) return;
  state.date = addDays(state.date, 1);
  state.autoDate = state.date === todayStr();
  render();
};
actions['day-today'] = () => { state.date = todayStr(); state.autoDate = true; render(); };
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
  const i = s.products.findIndex((e) => e.id === id);
  if (i >= 0) s.products.splice(i, 1);
  else s.products.push({ id, at: Date.now() });
  await saveSession(s);
  render();
};
actions['prod-same'] = async (el) => {
  const from = await db.get('sessions', el.dataset.from);
  if (!from) return;
  const s = await getSession(state.date, state.slot);
  const now = Date.now();
  s.products = from.products.map((e, i) => ({ id: e.id, at: now + i }));
  await saveSession(s);
  render();
};
actions['prod-reset'] = async () => {
  const s = await getSession(state.date, state.slot);
  s.products = [];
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
    onPhoto: async (angle, blob, meta) => {
      if (blob.type && blob.type !== 'image/jpeg') blob = await toJpeg(blob);
      const { thumb, width, height, brightness } = await makeThumb(blob);
      const warnings = [];
      if (brightness < 60) warnings.push('dunkel');
      if (brightness > 230) warnings.push('hell');
      const old = (await db.getAllByIndex('photos', 'session', sid(date, slot))).filter((p) => p.angle === angle);
      for (const o of old) await db.del('photos', o.id);
      await db.put('photos', {
        id: uid(), sessionId: sid(date, slot), date, slot, angle, takenAt: Date.now(),
        blob, thumb, width, height, warnings,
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
    p.width ? `${p.width}×${p.height}` : null,
    m.method === 'takePhoto' ? 'Kamerafoto' : 'Videobild',
    m.manual ? 'manuell ausgelöst' : (m.autoGuided ? 'automatisch ausgelöst' : null),
    m.yaw != null ? `Drehung ${m.yaw}°, Neigung ${Math.round((m.pitch - (m.pitchRef || 0)) * 10) / 10}°, Abstand ${m.faceSize}` : null,
    m.photoBrightness != null ? `Helligkeit ${m.photoBrightness}` : null,
  ].filter(Boolean).join(' · ');
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<div class="vbar"><button class="btn small" data-v="close">Schließen</button>
      <div class="grow" style="text-align:center">${esc(ANGLE_LABELS[p.angle] || p.angle)}</div>
      <button class="btn small" data-v="del">Löschen</button></div>
    <img src="${url}" alt="">
    <div class="vfoot">${esc(facts)}${p.warnings?.length ? `<br>Hinweis: ${esc(p.warnings.join(', '))}` : ''}</div>`;
  document.body.appendChild(v);
  const shut = () => { v.remove(); URL.revokeObjectURL(url); };
  v.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    if (b.dataset.v === 'close') shut();
    if (b.dataset.v === 'del') {
      if (await confirmDialog('Dieses Foto löschen?', { ok: 'Löschen', danger: true })) {
        await db.del('photos', p.id);
        shut();
        render();
      }
    }
  });
};

// ---------- Hautgefühl ----------
actions['feel-add'] = async () => {
  const [products, sessions] = await Promise.all([db.getAll('products'), db.getAll('sessions')]);
  const counts = countUsage(sessions);
  const list = sortProducts(products.filter((p) => !p.archived), counts);
  const f = { art: null, staerke: null, zeitpunkt: null, productId: lastAppliedProductId(sessions) };
  if (f.productId && !list.some((p) => p.id === f.productId)) f.productId = null;
  const group = (field, values) => `<div class="chips" data-f="${field}">${values.map((v) =>
    `<button class="chip" data-fv="${esc(v)}">${esc(v)}</button>`).join('')}</div>`;
  const el = openSheet(`
    <div class="sheet-head"><h2>Hautgefühl</h2><button class="linkbtn" data-action="sheet-close">Abbrechen</button></div>
    <h3>Art</h3>${group('art', FEEL_ART)}
    <h3>Stärke</h3>${group('staerke', FEEL_STAERKE)}
    <h3>Zeitpunkt</h3>${group('zeitpunkt', FEEL_ZEIT)}
    <h3>Produkt</h3>
    <select class="input" data-f-product>
      <option value="">kein bestimmtes Produkt</option>
      ${list.map((p) => `<option value="${p.id}" ${p.id === f.productId ? 'selected' : ''}>${esc(p.name)}${p.brand ? ` (${esc(p.brand)})` : ''}</option>`).join('')}
    </select>
    <p class="small muted" style="margin:6px 0 16px">Vorausgewählt ist das zuletzt aufgetragene Produkt.</p>
    <button class="btn primary block" data-f-save disabled>Eintragen</button>`);
  const saveBtn = el.querySelector('[data-f-save]');
  const refresh = () => {
    el.querySelectorAll('[data-f]').forEach((g) => g.querySelectorAll('.chip').forEach((c) =>
      c.classList.toggle('on', f[g.dataset.f] === c.dataset.fv)));
    saveBtn.disabled = !(f.art && f.staerke && f.zeitpunkt);
  };
  el.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-fv]');
    if (chip) {
      const field = chip.parentElement.dataset.f;
      f[field] = f[field] === chip.dataset.fv ? null : chip.dataset.fv;
      refresh();
      return;
    }
    if (e.target.closest('[data-f-save]')) {
      f.productId = el.querySelector('[data-f-product]').value || null;
      await db.put('feelings', {
        id: uid(), date: state.date, slot: state.slot, createdAt: Date.now(),
        art: f.art, staerke: f.staerke, zeitpunkt: f.zeitpunkt, productId: f.productId,
      });
      closeSheet();
      toast('Eingetragen');
      render();
    }
  });
};
actions['feel-del'] = async (el) => {
  if (!(await confirmDialog('Diesen Eintrag löschen?', { ok: 'Löschen', danger: true }))) return;
  await db.del('feelings', el.dataset.id);
  render();
};

// ---------------------------------------------------------------------------
// VERLAUF
// ---------------------------------------------------------------------------
VIEWS.verlauf = async () => {
  const [sessions, days, feelings, photos] = await Promise.all(
    ['sessions', 'days', 'feelings', 'photos'].map((s) => db.getAll(s)));
  const dates = [...new Set([...sessions.map((s) => s.date), ...days.map((d) => d.date),
    ...feelings.map((f) => f.date), ...photos.map((p) => p.date)])].sort().reverse();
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
    const nFeel = feelings.filter((f) => f.date === date).length;
    const nPhotos = photos.filter((p) => p.date === date).length;
    const facts = [
      d.zucker ? `Zucker ${d.zucker}` : null,
      d.sport === true ? 'Sport' : d.sport === false ? 'kein Sport' : null,
      d.rasur === true ? 'Rasur' : d.rasur === false ? 'keine Rasur' : null,
      nProd ? `${nProd}× Pflege` : null,
      nFeel ? `${nFeel}× Hautgefühl` : null,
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
    <div class="row gap" style="margin-bottom:14px">
      <button class="btn primary grow" data-action="scan">Barcode scannen</button>
      <button class="btn grow" data-action="prod-new">Manuell anlegen</button>
    </div>`;
  if (!list.length) {
    return h + `<div class="card empty-state"><div class="big">Noch keine Produkte</div>
      Einmal pro Produkt den Barcode scannen. Fehlt die Inhaltsstoffliste, scannst du die Rückseite per Live Text.</div>`;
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

function ingredientPreview(text, conc) {
  const list = parseIngredients(text);
  if (!list.length) return { html: '', list };
  const nW = list.filter((i) => i.tags.includes('wirkstoff'));
  const nD = list.filter((i) => i.tags.includes('duftstoff')).length;
  const nK = list.filter((i) => i.tags.includes('konservierer')).length;
  let html = `<div class="small muted">${list.length} Stoffe erkannt${nW.length ? ` · ${nW.length} Wirkstoff${nW.length > 1 ? 'e' : ''}` : ''}${nD ? ` · ${nD} Duftstoff${nD > 1 ? 'e' : ''}` : ''}${nK ? ` · ${nK} Konservierer` : ''}</div>
    <div class="ing-list">${list.map((i) => `<span class="ing ${i.tags.join(' ')}" title="${esc(i.raw)}">${esc(i.name)}${i.tags.map((t) => ` <span class="badge ${t}">${TAG_LABELS[t]}</span>`).join('')}</span>`).join('')}</div>`;
  if (nW.length) {
    html += `<h3>Konzentration (optional)</h3>${nW.map((i) => {
      const v = conc[i.key] ?? i.conc ?? '';
      return `<div class="field-row"><div class="label">${esc(i.name)}${i.group && i.group !== i.name ? ` <span class="muted small">${esc(i.group)}</span>` : ''}</div>
        <div class="row gap"><input class="input" style="width:90px;min-height:42px" inputmode="decimal" data-conc="${i.key}" value="${esc(v)}" placeholder="–"><span>%</span></div></div>`;
    }).join('')}`;
  }
  return { html, list };
}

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
      <div class="livetext"><strong>Rückseite scannen mit Live Text:</strong> ins Feld tippen, dann lange drücken → Symbol „Text scannen“ → Kamera auf die Liste halten → „Einfügen“.</div>
      <textarea class="input" name="ingredientsText" placeholder="z. B. Aqua, Glycerin, Niacinamide, …" autocomplete="off" autocorrect="off" spellcheck="false">${esc(p.ingredientsText)}</textarea>
    </div>
    <div class="ing-preview"></div>
    <label class="field" style="margin-top:16px"><span>Barcode</span><input class="input" name="barcode" inputmode="numeric" value="${esc(p.barcode)}" autocomplete="off"></label>
    <div class="switch-row"><div><span style="font-weight:600">Favorit</span><span class="sub">steht in der Pflege-Auswahl ganz oben</span></div>
      <label class="switch"><input type="checkbox" name="favorite" ${p.favorite ? 'checked' : ''}><span class="track"></span></label></div>
    ${p.source ? `<p class="small muted">Quelle: ${esc(p.source)}</p>` : ''}
    ${!isNew ? `<button class="btn ghost block" data-pe="delete" style="color:var(--warm);margin-top:18px">Produkt löschen</button>` : ''}
  `, { full: true });

  const q = (s) => el.querySelector(s);
  const ta = q('textarea[name=ingredientsText]');
  const preview = q('.ing-preview');
  const updatePreview = () => { preview.innerHTML = ingredientPreview(ta.value, p.concentrations).html; };
  updatePreview();
  ta.addEventListener('input', updatePreview);
  el.addEventListener('input', (e) => {
    const c = e.target.closest('[data-conc]');
    if (c) p.concentrations[c.dataset.conc] = c.value.trim();
  });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-type]');
    if (t) {
      p.type = p.type === t.dataset.type ? '' : t.dataset.type;
      el.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === p.type));
      return;
    }
    const b = e.target.closest('[data-pe]');
    if (!b) return;
    const act = b.dataset.pe;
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
    const list = parseIngredients(text);
    const conc = {};
    for (const i of list) {
      if (!i.tags.includes('wirkstoff')) continue;
      const v = (p.concentrations[i.key] ?? i.conc ?? '').toString().trim();
      if (v) conc[i.key] = v;
    }
    const now = Date.now();
    const rec = {
      ...prod,
      id: p.id || uid(),
      name,
      brand: q('input[name=brand]').value.trim(),
      barcode,
      type: p.type || '',
      ingredientsText: text,
      ingredients: list.map(({ raw, name: n, key, tags, group }) => ({ raw, name: n, key, tags, group })),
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
      <button class="btn ghost block" data-s="none" style="margin-top:10px;color:#fff;border-color:#666">Ohne Barcode anlegen</button>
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
    let data = { barcode: code };
    let notice;
    try {
      const r = await lookupOpenBeautyFacts(code);
      if (r.found) {
        data = { ...data, name: r.name, brand: r.brand, ingredientsText: r.ingredientsText, type: r.type, source: 'Open Beauty Facts' };
        notice = r.ingredientsText
          ? { text: 'Aus Open Beauty Facts übernommen. Kurz mit der Verpackung vergleichen – die Datenbank wird von Freiwilligen gepflegt.' }
          : { warm: true, text: 'Produkt gefunden, aber ohne Inhaltsstoffliste. Bitte die Rückseite per Live Text scannen.' };
      } else {
        notice = { warm: true, text: 'Nicht in Open Beauty Facts. Name eintragen und die Inhaltsstoffe per Live Text scannen.' };
      }
    } catch (e) {
      console.warn(e);
      notice = { warm: true, text: 'Open Beauty Facts ist gerade nicht erreichbar. Inhaltsstoffe per Live Text scannen.' };
    }
    close();
    openProductEditor(data, { notice });
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    if (b.dataset.s === 'close') close();
    if (b.dataset.s === 'none') { close(); openProductEditor({}); }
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
  const s = state.settings;
  const [lastBackup, modelInfo, photoCount] = await Promise.all([db.kvGet('lastBackupAt'), db.kvGet('modelInfo'), db.count('photos')]);
  let est = null;
  try { est = await navigator.storage?.estimate?.(); } catch {}
  try { state.persisted = await navigator.storage?.persisted?.(); } catch {}

  let h = await bannersHtml({ backup: false });
  h += `<h1 class="page-title">Einstellungen</h1>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">Fotos</div></div>
    ${ANGLE_ORDER.map((a) => sw('angle', a, s.angles[a], ANGLE_LABELS[a],
      { vorne: 'gerade in die Kamera', links: 'linke Gesichtsseite', rechts: 'rechte Gesichtsseite', unten: 'Kinn leicht angehoben', oben: 'Kinn leicht gesenkt' }[a])).join('')}
    ${sw('opt', 'autoShutter', s.autoShutter, 'Automatisch auslösen', 'sobald Winkel, Abstand und Licht passen')}
    ${sw('opt', 'showMetrics', s.showMetrics, 'Messwerte bei der Aufnahme zeigen', 'hilft beim Testen und für Rückmeldungen')}
    <div class="field-row"><div class="label">Abstand</div><div class="seg">${Object.entries(DISTANCE_OPTIONS).map(([k, o]) =>
      `<button data-action="set-distance" data-v="${k}" class="${s.distance === k ? 'on' : ''}">${o.label}</button>`).join('')}</div></div>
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
    <div class="field-row" style="margin-top:8px"><div class="label">Erinnern alle … Tage</div><div class="seg">${[3, 7, 14, 30].map((d) =>
      `<button data-action="set-reminder" data-v="${d}" class="${s.backupReminderDays === d ? 'on' : ''}">${d}</button>`).join('')}</div></div>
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
    <dl class="kv">
      <dt>Version</dt><dd>${APP_VERSION}</dd>
      <dt>Modus</dt><dd>${isStandalone() ? 'App (Home-Bildschirm)' : 'Browser'}</dd>
      <dt>Gesichtsmodell</dt><dd>${modelInfo?.error ? `Fehler: ${esc(modelInfo.error)}` : modelInfo?.source ? `${esc(modelInfo.source)}${modelInfo.delegate ? `, ${modelInfo.delegate}` : ''}` : 'noch nicht geladen'}</dd>
      <dt>Foto-Aufnahme</dt><dd>${typeof ImageCapture !== 'undefined' ? 'Kamerafoto (ImageCapture)' : 'Videobild (ImageCapture fehlt)'}</dd>
    </dl>
    <button class="btn block small" style="margin-top:12px" data-action="check-update">Nach Update suchen</button>
  </section>`;

  h += `<section class="card"><div class="card-head"><div class="card-title">Hinweise</div></div>
    <p class="hint">Die App gibt Hinweise und Zusammenhänge, keine Diagnosen. Sie ersetzt keinen Arztbesuch.</p>
    <p class="hint" style="margin:0">Fotos, Einträge und Auswertungen bleiben auf diesem iPhone. Nach außen geht nur die Barcode-Nummer an Open Beauty Facts – und, falls das Gesichtsmodell nicht mit hochgeladen wurde, einmalig dessen Download bei Google (ohne Fotos oder Daten).</p>
  </section>`;
  return h;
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
actions['set-reminder'] = async (el) => { state.settings.backupReminderDays = Number(el.dataset.v); await saveSettings(state.settings); render(); };
actions.persist = async () => {
  try { state.persisted = await navigator.storage.persist(); } catch {}
  toast(state.persisted ? 'Dauerhafter Speicher aktiv' : 'iOS hat abgelehnt – App vom Home-Bildschirm aus öffnen');
  render();
};
actions['check-update'] = async () => {
  if (!state.swReg) { toast('Updates nur in der installierten App'); return; }
  toast('Suche nach Updates …');
  try { await state.swReg.update(); } catch {}
  setTimeout(() => { if (!state.updateWaiting) toast('Kein Update gefunden'); }, 4000);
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
