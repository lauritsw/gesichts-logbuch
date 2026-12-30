// Gesichtskarte bearbeiten: mit zwei Fingern zoomen (nur die Karte), Arten aus der
// Leiste unten auf die Karte ziehen, Markierungen gedrückt halten und verschieben.
// Beim Ziehen zeigt eine Lupe die Stelle unter dem Finger vergrößert.

import * as db from './db.js';
import { esc, uid, toast, fmtDay } from './util.js';
import { MARK_ITEMS, itemFor, itemIcon, markerClass, markerScale } from './types.js';

const R_PX = 9;        // Markierung ohne Zoom (Radius in Punkten); 3.7: wächst beim Zoomen mit der Karte mit
const HIT_PX = 24;     // so nah muss man eine Markierung treffen
const LOUPE = 136;     // Durchmesser der Lupe
const HOLD_MS = 260;   // gedrückt halten, um eine Markierung zu verschieben

// ---------------------------------------------------------------------------
// Zoomen und Verschieben (nur innerhalb des Kartenbereichs)
// ---------------------------------------------------------------------------
// 3.9.3: Zoomen über die echte Größe statt CSS-Skalierung. Mit transform: scale() zeichnet Safari den
// Inhalt einmal in Bildschirmgröße und vergrößert dann dieses Bild – die Karte wirkt beim Zoomen
// unscharf, obwohl sie 2048 × 2048 Bildpunkte hat. Jetzt wird die Karte in der gezoomten Größe
// angelegt und aus der vollen Auflösung gezeichnet (wie das einzelne Foto in der Fotoansicht).
export function makeZoomPan(view, content, { min = 1, max = 6, onChange } = {}) {
  let s = 1, tx = 0, ty = 0, bw = 0, bh = 0;
  function base() {
    if (!bw) { bw = content.offsetWidth || view.clientWidth; bh = content.offsetHeight || view.clientHeight; }
  }
  function clamp() {
    const vw = view.clientWidth, vh = view.clientHeight;
    const cw = bw * s, ch = bh * s;
    tx = cw <= vw ? (vw - cw) / 2 : Math.min(0, Math.max(vw - cw, tx));
    ty = ch <= vh ? (vh - ch) / 2 : Math.min(0, Math.max(vh - ch, ty));
  }
  function apply() {
    base();
    clamp();
    content.style.width = `${bw * s}px`;
    content.style.height = `${bh * s}px`;
    content.style.transform = `translate(${tx}px, ${ty}px)`;
    onChange?.(s);
  }
  return {
    get scale() { return s; },
    get baseW() { base(); return bw; },
    setBase(w, h) { bw = w; bh = h; },
    apply,
    zoomAt(newS, cx, cy) {
      const r = view.getBoundingClientRect();
      const px = cx - r.left, py = cy - r.top;
      newS = Math.min(max, Math.max(min, newS));
      const k = newS / s;
      tx = px - (px - tx) * k;
      ty = py - (py - ty) * k;
      s = newS;
      apply();
    },
    panBy(dx, dy) { tx += dx; ty += dy; apply(); },
    reset() { s = 1; tx = 0; ty = 0; apply(); },
  };
}

// Zwei-Finger-Zoom für eine reine Ansicht (ohne Bearbeiten)
export function attachViewerZoom(view, content) {
  const zp = makeZoomPan(view, content);
  const pts = new Map();
  let pinch = null, pan = null, lastTap = 0;
  view.style.touchAction = 'none';
  view.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { view.setPointerCapture?.(e.pointerId); } catch {}
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), s0: zp.scale, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      pan = null;
    } else if (pts.size === 1) {
      pan = { x: e.clientX, y: e.clientY, moved: false };
    }
  });
  view.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zp.zoomAt(pinch.s0 * d / Math.max(1, pinch.d0), mx, my);
      zp.panBy(mx - pinch.mx, my - pinch.my);
      pinch.mx = mx; pinch.my = my; pinch.s0 = zp.scale; pinch.d0 = d;
    } else if (pan) {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (Math.hypot(dx, dy) > 4) pan.moved = true;
      if (zp.scale > 1) zp.panBy(dx, dy);
      pan.x = e.clientX; pan.y = e.clientY;
    }
  });
  const end = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (!pts.size) {
      if (pan && !pan.moved) {
        const now = Date.now();
        if (now - lastTap < 320) { zp.zoomAt(zp.scale > 1.2 ? 1 : 3, e.clientX, e.clientY); lastTap = 0; } else lastTap = now;
      }
      pan = null;
    }
  };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  requestAnimationFrame(() => zp.apply());
  return zp;
}

// iOS: Zoomen der ganzen Seite verhindern, solange ein Kartenfenster offen ist
let blockers = 0;
const stopGesture = (e) => e.preventDefault();
function blockPageZoom(on) {
  blockers += on ? 1 : -1;
  if (on && blockers === 1) {
    document.addEventListener('gesturestart', stopGesture, { passive: false });
    document.addEventListener('gesturechange', stopGesture, { passive: false });
  } else if (!on && blockers === 0) {
    document.removeEventListener('gesturestart', stopGesture);
    document.removeEventListener('gesturechange', stopGesture);
  }
}
export { blockPageZoom };

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------
// opts: { sid, date, slot, mapUrl, zoneAt(u,v), pimplesAt(pimples,date), loadSuggestions(), onSuggestion(s, refresh),
//         onEdit(p, refresh), onInfo(item), onClose }
export async function openMapEditor(opts) {
  const { date, slot, mapUrl } = opts;
  const root = document.createElement('div');
  root.className = 'mapedit';
  root.innerHTML = `
    <div class="me-bar">
      <button class="btn small" data-me="close">Fertig</button>
      <div class="grow me-title">${esc(fmtDay(date))} · ${slot === 'morgen' ? 'Morgens' : 'Abends'}</div>
      <button class="btn small" data-me="help" aria-label="Erklärung">?</button>
    </div>
    <div class="me-view">
      <div class="me-content">
        <img src="${mapUrl}" alt="Gesichtskarte" draggable="false">
      </div>
      <svg class="me-marks"></svg>
      <div class="me-zoomhint">Mit zwei Fingern zoomen</div>
    </div>
    <div class="me-tip">Ziehen = markieren · Tippen = Erklärung · Markierung gedrückt halten = verschieben</div>
    <div class="me-palette">${MARK_ITEMS.map((it) => `<div class="me-item" data-key="${it.key}">${itemIcon(it, 34)}<span>${esc(it.short)}</span></div>`).join('')}</div>
    <div class="me-loupe" hidden><div class="lp-inner"><img src="${mapUrl}" alt="" draggable="false"><svg preserveAspectRatio="none"></svg></div><div class="lp-cross"></div></div>
    <div class="me-ghost" hidden></div>`;
  document.body.appendChild(root);
  document.body.classList.add('no-scroll');
  blockPageZoom(true);

  const view = root.querySelector('.me-view');
  const content = root.querySelector('.me-content');
  const svg = view.querySelector('.me-marks');
  const loupe = root.querySelector('.me-loupe');
  const lpInner = loupe.querySelector('.lp-inner');
  const lpImg = lpInner.querySelector('img');
  const lpSvg = lpInner.querySelector('svg');
  const ghost = root.querySelector('.me-ghost');

  let items = [];
  let sugs = [];     // Vorschläge der automatischen Erkennung (nur antippen, nicht verschieben)
  let hideId = null; // Markierung, die gerade verschoben wird
  const zp = makeZoomPan(view, content, { onChange: () => drawMarkers() });

  function layout() {
    const side = Math.min(view.clientWidth, view.clientHeight);
    zp.setBase(side, side);
    zp.apply();
  }

  async function reload() {
    const all = opts.loadPimples ? await opts.loadPimples() : await db.getAll('pimples');
    const { active, marks } = opts.pimplesAt(all, date, slot);
    items = [...marks, ...active];
    try { sugs = opts.loadSuggestions ? await opts.loadSuggestions() : []; } catch { sugs = []; }
    drawMarkers();
  }

  // Kreise in Bildschirm-Punkten: Lage (x0, y0) und Größe (w) der Karte auf dem Bildschirm,
  // Radius fest auf der Karte (R_PX bei Zoom 1) → beim Zoomen bleibt der Kreis um die Stelle herum,
  // die Linie bleibt gleich dünn.
  function sugCircles(x0, y0, w, r) {
    return sugs.map((x) => {
      const c = `cx="${(x0 + x.u * w).toFixed(1)}" cy="${(y0 + x.v * w).toFixed(1)}" r="${r.toFixed(1)}"`;
      return `<circle ${c} class="mkr sug-bg"/><circle ${c} class="mkr sug"/>`;
    }).join('');
  }

  function circles(list, x0, y0, w, r) {
    return list.map((p) => {
      const cls = markerClass(p);
      const dashed = p.kind === 'mal' || (p.healedDate && p.healedDate <= date);
      return `<circle cx="${(x0 + p.u * w).toFixed(1)}" cy="${(y0 + p.v * w).toFixed(1)}" r="${(r * markerScale(p)).toFixed(1)}" class="${cls}${dashed ? ' dashed' : ''}"/>`;
    }).join('');
  }
  const rMap = () => R_PX / Math.max(1, zp.baseW); // Radius als Anteil der Kartenbreite (bei Zoom 1)

  function drawMarkers() {
    const vr = view.getBoundingClientRect(), cr = content.getBoundingClientRect();
    const x0 = cr.left - vr.left, y0 = cr.top - vr.top, w = cr.width || 1;
    const r = rMap() * w;
    svg.innerHTML = circles(items.filter((p) => p.id !== hideId), x0, y0, w, r) + sugCircles(x0, y0, w, r);
  }

  function uvAt(x, y) {
    const r = content.getBoundingClientRect();
    return { u: (x - r.left) / r.width, v: (y - r.top) / r.height };
  }

  function hitMarker(x, y) {
    const r = content.getBoundingClientRect();
    let best = null, bd = Math.max(HIT_PX, rMap() * r.width + 4); // im ganzen Kreis antippbar
    for (const p of [...items, ...sugs]) {
      const d = Math.hypot(r.left + p.u * r.width - x, r.top + p.v * r.height - y);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function showLoupe(x, y, item) {
    const { u, v } = uvAt(x, y);
    const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
    if (!inside) { loupe.hidden = true; return false; }
    const W = Math.max(zp.baseW * zp.scale * 2, zp.baseW * 3);
    lpImg.style.width = lpSvg.style.width = `${W}px`;
    lpImg.style.height = lpSvg.style.height = `${W}px`;
    const off = `translate(${LOUPE / 2 - u * W}px, ${LOUPE / 2 - v * W}px)`;
    lpImg.style.transform = lpSvg.style.transform = off;
    const rL = rMap() * W;
    lpSvg.setAttribute('viewBox', `0 0 ${W} ${W}`);
    lpSvg.innerHTML = circles(items.filter((p) => p.id !== hideId), 0, 0, W, rL) + sugCircles(0, 0, W, rL)
      + `<circle cx="${(u * W).toFixed(1)}" cy="${(v * W).toFixed(1)}" r="${(rL * markerScale(item)).toFixed(1)}" class="${markerClass(item)}${item.kind === 'mal' ? ' dashed' : ''} drag"/>`;
    let lx = x - LOUPE / 2, ly = y - LOUPE - 46;
    if (ly < 60) ly = y + 46;
    lx = Math.max(6, Math.min(window.innerWidth - LOUPE - 6, lx));
    loupe.style.transform = `translate(${lx}px, ${ly}px)`;
    loupe.hidden = false;
    return true;
  }

  function showGhost(x, y, item) {
    ghost.innerHTML = itemIcon(itemFor(item.kind ? item : { type: item.type }), 34);
    ghost.style.transform = `translate(${x - 17}px, ${y - 17}px)`;
    ghost.hidden = false;
  }

  async function dropNew(it, x, y) {
    const { u, v } = uvAt(x, y);
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const zone = opts.zoneAt(u, v);
    if (!zone) { toast('Dort ist keine Haut auf der Karte'); return; }
    // 3.9.4: an der Stelle eines kürzlich abgeheilten Pickels – derselbe oder neu? (null = abgebrochen)
    if (it.kind !== 'mal' && opts.beforeNewPimple) {
      const r = await opts.beforeNewPimple(round4(u), round4(v));
      if (!r?.neu) { if (r?.same) await reload(); return; }
    }
    const base = { id: uid(), u: round4(u), v: round4(v), zone, firstDate: date, firstSlot: slot, frame: opts.frame || null, fadedDate: null, marks: {}, createdAt: Date.now() };
    const rec = it.kind === 'mal'
      ? { ...base, kind: 'mal', type: 'Pickelmal', markColor: it.markColor, markType: it.markColor, healedDate: date }
      : { ...base, kind: 'pickel', type: null, size: it.size || 'normal', healedDate: null, markType: null };
    await db.put('pimples', rec);
    toast(`${it.short} markiert`);
    await reload();
  }

  async function dropMove(p, x, y) {
    const { u, v } = uvAt(x, y);
    const zone = u >= 0 && u <= 1 && v >= 0 && v <= 1 ? opts.zoneAt(u, v) : null;
    if (!zone) { toast('Dort ist keine Haut – Markierung bleibt, wo sie war'); return; }
    p.u = round4(u); p.v = round4(v); p.zone = zone;
    if (opts.frame) p.frame = opts.frame;
    if (p.healedDate) { p.marks = {}; } // Mal an neuer Stelle neu messen
    await db.put('pimples', p);
  }

  // ---------- Bedienung ----------
  const pts = new Map();
  let pinch = null, tap = null, drag = null, lastTap = 0;

  function startDrag(d) {
    d.started = true;
    clearTimeout(d.timer);
    if (d.kind === 'move') { hideId = d.p.id; drawMarkers(); }
  }
  function moveDrag(d, x, y) {
    const it = d.kind === 'new' ? d.item : d.p;
    const overMap = showLoupe(x, y, it);
    if (d.kind === 'new' && !overMap) showGhost(x, y, d.item); else ghost.hidden = true;
  }
  async function endDrag(d, x, y, cancel) {
    loupe.hidden = true; ghost.hidden = true;
    if (!cancel && d.started) {
      if (d.kind === 'new') await dropNew(d.item, x, y);
      else await dropMove(d.p, x, y);
    }
    hideId = null;
    await reload();
  }

  root.addEventListener('pointerdown', (e) => {
    const pal = e.target.closest('.me-item');
    if (pal) {
      e.preventDefault();
      try { pal.setPointerCapture?.(e.pointerId); } catch {}
      drag = { kind: 'new', item: MARK_ITEMS.find((x) => x.key === pal.dataset.key), x0: e.clientX, y0: e.clientY, started: false, pid: e.pointerId, el: pal };
      pal.classList.add('pressed');
      return;
    }
    if (!e.target.closest('.me-view')) return;
    e.preventDefault();
    if (e.isPrimary) { pts.clear(); pinch = null; } // erster Finger einer neuen Berührung: alte Finger sind vorbei
    try { view.setPointerCapture?.(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      if (drag && drag.kind === 'move') { clearTimeout(drag.timer); endDrag(drag, 0, 0, true); drag = null; }
      tap = null;
      const [a, b] = [...pts.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      return;
    }
    if (pts.size > 2) return;
    const hit = hitMarker(e.clientX, e.clientY);
    if (hit && sugs.includes(hit)) {
      tap = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, pid: e.pointerId, sug: hit };
    } else if (hit) {
      drag = { kind: 'move', p: hit, x0: e.clientX, y0: e.clientY, started: false, pid: e.pointerId };
      drag.timer = setTimeout(() => { if (drag && !drag.started) { startDrag(drag); moveDrag(drag, drag.x0, drag.y0); } }, HOLD_MS);
    } else {
      tap = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, pid: e.pointerId };
    }
  });

  root.addEventListener('pointermove', (e) => {
    if (drag && drag.pid === e.pointerId) {
      const dist = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0);
      if (!drag.started && dist > 7) startDrag(drag);
      if (drag.started) moveDrag(drag, e.clientX, e.clientY);
      return;
    }
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zp.zoomAt(zp.scale * d / Math.max(1, pinch.d0), mx, my);
      zp.panBy(mx - pinch.mx, my - pinch.my);
      pinch = { d0: d, mx, my };
      root.querySelector('.me-zoomhint')?.remove();
      return;
    }
    if (tap && tap.pid === e.pointerId) {
      const dx = e.clientX - tap.x, dy = e.clientY - tap.y;
      if (Math.hypot(e.clientX - tap.x0, e.clientY - tap.y0) > 7) tap.moved = true;
      if (tap.moved && zp.scale > 1) zp.panBy(dx, dy);
      tap.x = e.clientX; tap.y = e.clientY;
    }
  });

  const finish = async (e, cancel) => {
    // 3.7: den Finger immer austragen – vorher blieb er nach Antippen/Verschieben einer Markierung
    // in der Liste; der nächste einzelne Finger galt dann als zweiter → Verschieben zoomte.
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (drag && drag.pid === e.pointerId) {
      const d = drag;
      drag = null;
      clearTimeout(d.timer);
      d.el?.classList.remove('pressed');
      if (d.started) { await endDrag(d, e.clientX, e.clientY, cancel); return; }
      if (cancel) return;
      if (d.kind === 'new') opts.onInfo?.(d.item);
      else opts.onEdit?.(d.p, reload);
      return;
    }
    if (tap && tap.pid === e.pointerId) {
      const t = tap;
      tap = null;
      if (cancel || t.moved) return;
      if (t.sug) { opts.onSuggestion?.(t.sug, reload); return; }
      const now = Date.now();
      if (now - lastTap < 320) { zp.zoomAt(zp.scale > 1.2 ? 1 : 3, e.clientX, e.clientY); lastTap = 0; return; }
      lastTap = now;
    }
  };
  root.addEventListener('pointerup', (e) => finish(e, false));
  root.addEventListener('pointercancel', (e) => finish(e, true));

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-me]');
    if (!b) return;
    if (b.dataset.me === 'close') close();
    else if (b.dataset.me === 'help') opts.onInfo?.(null);
  });

  function close() {
    root.remove();
    blockPageZoom(false);
    document.body.classList.remove('no-scroll');
    window.removeEventListener('resize', layout);
    opts.onClose?.();
  }
  window.addEventListener('resize', layout);
  layout();
  await reload();
  return { reload, close };
}

function round4(x) { return Math.round(x * 10000) / 10000; }

// ---------------------------------------------------------------------------
// 3.10.0: Stellen für Zinksalbe / Pickel-Patch antippen
// ---------------------------------------------------------------------------
// opts: { title, sub, mapUrl, kind: 'Zinksalbe'|'Pickel-Patch', items (Pickel/Male zur Orientierung),
//         spots [{u, v, pid}], whole, canRemove, onSave(spots, { whole }), onRemove(), onClose }
// 3.13.0: Zinksalbe auch „Auf ganzem Gesicht verteilt“ (dünne Schicht überall) – dann keine Stellen.
// Der Knopf speichert sofort; eine Stelle antippen schaltet wieder auf einzelne Stellen um.
// Tippen = Stelle setzen (auf einem Pickel: genau auf ihn), erneut tippen = entfernen; zwei Finger = zoomen.
// Gedrückt halten = Lupe; mit dem Finger genau hinschieben, loslassen = Stelle setzen (auf einer Stelle:
// sie verschieben).
export function openSpotPicker(opts) {
  const patch = opts.kind === 'Pickel-Patch';
  const root = document.createElement('div');
  root.className = 'mapedit spotpick';
  root.innerHTML = `
    <div class="me-bar">
      <button class="btn small" data-sp="cancel">Abbrechen</button>
      <div class="grow me-title">${esc(opts.title)}</div>
      <button class="btn small primary" data-sp="save">Fertig</button>
    </div>
    <div class="me-view">
      <div class="me-content"><img src="${opts.mapUrl}" alt="Gesichtskarte" draggable="false"></div>
      <svg class="me-marks"></svg>
      <div class="me-zoomhint">Mit zwei Fingern zoomen</div>
    </div>
    <div class="me-tip"><span data-sp-count></span>${opts.sub ? ` · ${esc(opts.sub)}` : ''}<br>Tippen = Stelle setzen · noch einmal tippen = entfernen · gedrückt halten = Lupe</div>
    <div class="sp-foot">${patch ? '' : '<button class="btn block" data-sp="whole"></button>'}${opts.canRemove ? '<button class="linkbtn danger" data-sp="remove">Heute nicht benutzt</button>' : ''}</div>
    <div class="me-loupe" hidden><div class="lp-inner"><img src="${opts.mapUrl}" alt="" draggable="false"><svg preserveAspectRatio="none"></svg></div><div class="lp-cross"></div></div>`;
  document.body.appendChild(root);
  document.body.classList.add('no-scroll');
  blockPageZoom(true);
  const view = root.querySelector('.me-view'), content = root.querySelector('.me-content'), svg = root.querySelector('.me-marks');
  const loupe = root.querySelector('.me-loupe'), lpInner = loupe.querySelector('.lp-inner');
  const lpImg = lpInner.querySelector('img'), lpSvg = lpInner.querySelector('svg');
  let hold = null; // { idx (verschobene Stelle oder -1), u, v } während Lupe
  const spots = (opts.spots || []).map((x) => ({ ...x }));
  let whole = !patch && !!opts.whole && !spots.length;
  const items = opts.items || [];
  const zp = makeZoomPan(view, content, { onChange: () => draw() });
  const layout = () => { const side = Math.min(view.clientWidth, view.clientHeight); zp.setBase(side, side); zp.apply(); };
  const rMap = () => R_PX / Math.max(1, zp.baseW);

  // Pickel/Male und Stellen zeichnen (x0, y0, w: Lage und Größe der Karte; r: Kreisradius)
  function shapes(x0, y0, w, r) {
    const pim = items.map((p) => `<circle cx="${(x0 + p.u * w).toFixed(1)}" cy="${(y0 + p.v * w).toFixed(1)}" r="${(r * markerScale(p)).toFixed(1)}" class="${markerClass(p)}${p.kind === 'mal' || p.healedDate ? ' dashed' : ''}"/>`).join('');
    const one = (x, extra = '') => {
      const cx = x0 + x.u * w, cy = y0 + x.v * w, a = r * 1.25;
      return patch
        ? `<rect x="${(cx - a).toFixed(1)}" y="${(cy - a).toFixed(1)}" width="${(2 * a).toFixed(1)}" height="${(2 * a).toFixed(1)}" rx="${(a * 0.45).toFixed(1)}" class="spot patch${extra}"/>`
        : `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 0.55).toFixed(1)}" class="spot salbe${extra}"/>`;
    };
    const sp = spots.filter((_, i) => !hold || i !== hold.idx).map((x) => one(x)).join('');
    return pim + sp + (hold && hold.u != null ? one(hold, ' drag') : '');
  }
  function draw() {
    const vr = view.getBoundingClientRect(), cr = content.getBoundingClientRect();
    const w = cr.width || 1;
    svg.innerHTML = shapes(cr.left - vr.left, cr.top - vr.top, w, rMap() * w);
    if (whole && spots.length) whole = false;
    root.querySelector('[data-sp-count]').textContent = whole ? 'Auf ganzem Gesicht verteilt' : spots.length === 1 ? '1 Stelle' : `${spots.length} Stellen`;
    const wb = root.querySelector('[data-sp="whole"]');
    if (wb) { wb.classList.toggle('primary', whole); wb.textContent = `${whole ? '✓ ' : ''}Auf ganzem Gesicht verteilt`; }
  }
  function uvAt(x, y) { const r = content.getBoundingClientRect(); return { u: (x - r.left) / r.width, v: (y - r.top) / r.height }; }
  // Lupe über dem Finger (wie im Pickel-Editor)
  function showLoupe(x, y) {
    const { u, v } = uvAt(x, y);
    if (u < 0 || u > 1 || v < 0 || v > 1) { loupe.hidden = true; hold.u = null; draw(); return; }
    hold.u = u; hold.v = v;
    const W = Math.max(zp.baseW * zp.scale * 2, zp.baseW * 3);
    lpImg.style.width = lpSvg.style.width = `${W}px`;
    lpImg.style.height = lpSvg.style.height = `${W}px`;
    lpImg.style.transform = lpSvg.style.transform = `translate(${LOUPE / 2 - u * W}px, ${LOUPE / 2 - v * W}px)`;
    lpSvg.setAttribute('viewBox', `0 0 ${W} ${W}`);
    lpSvg.innerHTML = shapes(0, 0, W, rMap() * W);
    let lx = x - LOUPE / 2, ly = y - LOUPE - 46;
    if (ly < 60) ly = y + 46;
    lx = Math.max(6, Math.min(window.innerWidth - LOUPE - 6, lx));
    loupe.style.transform = `translate(${lx}px, ${ly}px)`;
    loupe.hidden = false;
    draw();
  }
  function near(list, x, y) {
    const r = content.getBoundingClientRect();
    let best = -1, bd = Math.max(HIT_PX, rMap() * r.width + 4);
    list.forEach((p, i) => { const d = Math.hypot(r.left + p.u * r.width - x, r.top + p.v * r.height - y); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function tapAt(x, y) {
    const r = content.getBoundingClientRect();
    const u = (x - r.left) / r.width, v = (y - r.top) / r.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const si = near(spots, x, y);
    if (si >= 0) { spots.splice(si, 1); draw(); return; }
    const pi = near(items, x, y);
    if (pi >= 0) { const p = items[pi]; if (!spots.some((s) => s.pid === p.id)) spots.push({ u: p.u, v: p.v, pid: p.id }); }
    else spots.push({ u: round4(u), v: round4(v) });
    draw();
  }

  const pts = new Map();
  let pinch = null, tap = null;
  const stopHold = () => { if (tap) clearTimeout(tap.timer); hold = null; loupe.hidden = true; };
  view.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (e.isPrimary) { pts.clear(); pinch = null; stopHold(); }
    try { view.setPointerCapture?.(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      stopHold(); tap = null; draw();
      const [a, b] = [...pts.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    } else if (pts.size === 1) {
      const t = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, pid: e.pointerId };
      // gedrückt halten → Lupe; auf einer Stelle: diese verschieben
      t.timer = setTimeout(() => {
        if (tap !== t || t.moved) return;
        hold = { idx: near(spots, t.x, t.y) };
        showLoupe(t.x, t.y);
      }, HOLD_MS);
      tap = t;
    }
  });
  view.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zp.zoomAt(zp.scale * d / Math.max(1, pinch.d0), mx, my);
      zp.panBy(mx - pinch.mx, my - pinch.my);
      pinch = { d0: d, mx, my };
      root.querySelector('.me-zoomhint')?.remove();
    } else if (tap && tap.pid === e.pointerId) {
      if (hold) { tap.x = e.clientX; tap.y = e.clientY; showLoupe(e.clientX, e.clientY); return; }
      if (Math.hypot(e.clientX - tap.x0, e.clientY - tap.y0) > 7) tap.moved = true;
      if (tap.moved && zp.scale > 1) zp.panBy(e.clientX - tap.x, e.clientY - tap.y);
      tap.x = e.clientX; tap.y = e.clientY;
    }
  });
  const end = (e, cancel) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (tap && tap.pid === e.pointerId) {
      const t = tap; tap = null; clearTimeout(t.timer);
      if (hold) { // Lupe: genau hier setzen bzw. hierher verschieben
        const h = hold; hold = null; loupe.hidden = true;
        if (!cancel && h.u != null) {
          const r = content.getBoundingClientRect(), rr = rMap() * r.width;
          let pid = null, bd = rr; // auf einem Pickel (innerhalb seines Kreises) losgelassen → ihm zuordnen
          for (const p of items) { const d = Math.hypot((p.u - h.u) * r.width, (p.v - h.v) * r.height); if (d <= bd) { bd = d; pid = p.id; } }
          const spot = { u: round4(h.u), v: round4(h.v), ...(pid ? { pid } : {}) };
          if (h.idx >= 0) spots[h.idx] = spot; else spots.push(spot);
        }
        draw();
        return;
      }
      if (!cancel && !t.moved) tapAt(e.clientX, e.clientY);
    }
  };
  view.addEventListener('pointerup', (e) => end(e, false));
  view.addEventListener('pointercancel', (e) => end(e, true));

  function close() {
    root.remove();
    blockPageZoom(false);
    document.body.classList.remove('no-scroll');
    window.removeEventListener('resize', layout);
    opts.onClose?.();
  }
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sp]');
    if (!b) return;
    const a = b.dataset.sp;
    if (a === 'save') await opts.onSave?.(whole ? [] : spots.map((x) => ({ u: round4(x.u), v: round4(x.v), ...(x.pid ? { pid: x.pid } : {}) })), { whole });
    else if (a === 'whole') await opts.onSave?.([], { whole: true });
    else if (a === 'remove') await opts.onRemove?.();
    close();
  });
  window.addEventListener('resize', layout);
  layout();
  draw();
  return { close };
}
