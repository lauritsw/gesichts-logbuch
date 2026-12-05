// Version 3.1: Inhaltsstoffliste und Produktname per Foto erkennen,
// Produkte in Open Beauty Facts über den Namen suchen.

import { esc, openSheet, closeSheet, toast } from './util.js';
import { searchOpenBeautyFacts } from './barcode.js';

// Knopf, der die Kamera (bzw. Fotoauswahl) öffnet – als <label>, damit iOS den Tipp direkt annimmt
export function photoButton(kind, label, { capture = true, cls = 'btn small' } = {}) {
  return `<label class="${cls} photo-btn">${esc(label)}<input type="file" accept="image/*" ${capture ? 'capture="environment"' : ''} data-photo="${kind}"></label>`;
}

function statusHtml(text) {
  return `<p class="hint ocr-status"><span class="spinner"></span><span>${esc(text)}</span></p>`;
}

// ---------------------------------------------------------------------------
// Inhaltsstoffe: Foto → erkannte Zeilen → Liste automatisch gefunden, Zeilen an-/abwählbar
// ---------------------------------------------------------------------------
export function openIngredientScan(file) {
  return new Promise((resolve) => {
    let result = null;
    const el = openSheet(`
      <div class="sheet-head"><button class="linkbtn" data-oc="cancel">Abbrechen</button><h2>Inhaltsstoffe</h2><span style="width:70px"></span></div>
      <div class="ocr-body">${statusHtml('Foto wird vorbereitet …')}</div>`, { full: true, onClose: () => resolve(result) });
    const body = el.querySelector('.ocr-body');
    let canvas = null, lines = [], sel = new Set(), found = null, photoUrl = null;
    const ocrP = import('./ocr.js');

    const setStatus = (t) => { const s = body.querySelector('.ocr-status span:last-child'); if (s) s.textContent = t; };

    async function run(c) {
      const ocr = await ocrP;
      body.innerHTML = statusHtml('Text wird gelesen …');
      canvas = c;
      try {
        const r = await ocr.recognize(canvas, setStatus);
        lines = r.lines;
      } catch (e) {
        console.error(e);
        body.innerHTML = `<p class="hint">Texterkennung hat nicht geklappt: ${esc(e.message || String(e))}. Beim ersten Mal braucht sie Internet (ca. 7 MB).</p>
          ${photoButton('ocr-ing', 'Neues Foto', { cls: 'btn block' })}`;
        return;
      }
      found = ocr.findIngredients(lines);
      sel = found ? new Set(found.sel) : new Set();
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85)));
      draw();
    }

    async function text() {
      const ocr = await ocrP;
      return ocr.joinLines(lines, sel, { cutFirst: found?.cut || 0, firstIndex: found?.start ?? -1 });
    }

    async function draw() {
      if (!lines.length) {
        body.innerHTML = `<p class="hint">Kein Text erkannt. Am besten nah ran, die Liste gerade und gut beleuchtet fotografieren.</p>
          <div class="ocr-actions">${photoButton('ocr-ing', 'Neues Foto', { cls: 'btn' })}<button class="btn" data-oc="rotate">Foto drehen</button></div>`;
        return;
      }
      const W = canvas.width, H = canvas.height;
      const boxes = lines.map((l, i) => `<div class="ocr-box${sel.has(i) ? ' on' : ''}" style="left:${l.box[0] / W * 100}%;top:${l.box[1] / H * 100}%;width:${(l.box[2] - l.box[0]) / W * 100}%;height:${(l.box[3] - l.box[1]) / H * 100}%"></div>`).join('');
      const t = await text();
      body.innerHTML = `
        <p class="hint">${found ? 'Die Liste wurde gefunden und ist markiert. Fehlt etwas oder ist zu viel dabei, tippe die Zeilen unten an.' : 'Die Liste wurde nicht automatisch gefunden. Tippe unten die Zeilen an, die dazugehören.'}</p>
        <div class="ocr-photo"><img src="${photoUrl}" alt="">${boxes}</div>
        <div class="ocr-lines">${lines.map((l, i) => `<button class="ocr-line${sel.has(i) ? ' on' : ''}" data-line="${i}"><span class="ck"></span><span>${esc(l.text)}</span></button>`).join('')}</div>
        <div class="field"><span>Wird übernommen</span><div class="ocr-result">${t ? esc(t) : '<span class="muted">noch nichts ausgewählt</span>'}</div></div>
        <p class="small muted">Erkannter Text kann Lesefehler haben – nach dem Übernehmen kurz mit der Verpackung vergleichen.</p>
        <button class="btn primary block" data-oc="take" ${t ? '' : 'disabled'}>Übernehmen</button>
        <div class="ocr-actions">${photoButton('ocr-ing', 'Neues Foto', { cls: 'btn' })}<button class="btn" data-oc="rotate">Foto drehen</button></div>`;
    }

    el.addEventListener('click', async (e) => {
      const ln = e.target.closest('[data-line]');
      if (ln) {
        const i = Number(ln.dataset.line);
        if (sel.has(i)) sel.delete(i); else sel.add(i);
        await draw();
        return;
      }
      const b = e.target.closest('[data-oc]');
      if (!b) return;
      if (b.dataset.oc === 'cancel') closeSheet();
      if (b.dataset.oc === 'take') { result = await text(); closeSheet(); }
      if (b.dataset.oc === 'rotate' && canvas) { const ocr = await ocrP; await run(ocr.rotateCanvas(canvas)); }
    });
    el.addEventListener('change', async (e) => {
      const inp = e.target.closest('input[data-photo]');
      if (!inp?.files?.[0]) return;
      const ocr = await ocrP;
      await run(await ocr.fileToCanvas(inp.files[0]));
    });

    (async () => {
      const ocr = await ocrP;
      await run(await ocr.fileToCanvas(file));
    })().catch((e) => { body.innerHTML = `<p class="hint">Das Foto konnte nicht gelesen werden: ${esc(e.message || String(e))}</p>`; });
  });
}

// ---------------------------------------------------------------------------
// Produkt über den Namen suchen (Open Beauty Facts), optional Name per Foto
// opts: { barcode, query, onPick(data, notice), onManual() }
// ---------------------------------------------------------------------------
export function openProductSearch(opts = {}) {
  const el = openSheet(`
    <div class="sheet-head"><button class="linkbtn" data-ps="cancel">Abbrechen</button><h2>Produkt suchen</h2><span style="width:70px"></span></div>
    ${opts.barcode ? `<div class="banner warm">Barcode ${esc(opts.barcode)} ist nicht in Open Beauty Facts. Such das Produkt über Marke und Namen.</div>` : ''}
    <input class="input" type="search" enterkeyhint="search" placeholder="Marke und Name" value="${esc(opts.query || '')}" data-ps-q autocomplete="off">
    <p class="small muted" style="margin:6px 0 0">Marke, Name oder ein Wortteil, z. B. „CeraVe“ oder „Azelain“ – oder die Vorderseite fotografieren.</p>
    <div class="ps-buttons"><button class="btn primary" data-ps="go">Suchen</button>${photoButton('ocr-name', 'Name fotografieren', { cls: 'btn' })}</div>
    <div class="ps-cands"></div>
    <div class="ps-results"></div>
    <button class="btn ghost block" data-ps="manual" style="margin-top:14px">Ohne Datenbank selbst anlegen</button>
    <p class="small muted ps-src" style="margin-top:10px">Open Beauty Facts · Daten: Open Database License · Fotos: CC BY-SA 3.0</p>`, { full: true });
  const q = el.querySelector('[data-ps-q]');
  const results = el.querySelector('.ps-results');
  const cands = el.querySelector('.ps-cands');
  let lastQuery = '', lastAt = 0, items = [];

  // Liste auf dem Gerät (Wortteile, Tippfehler, Marken); ohne Liste: Suche direkt bei Open Beauty Facts
  let local = null;
  const ps = import('./prodsearch.js');
  ps.then((m) => m.loadIndex()).then((ix) => {
    local = ix;
    el.querySelector('.ps-src').textContent = `${ix.nShared ? `${ix.nShared} aus der gemeinsamen Liste · ` : ''}Produkte mit Inhaltsstoffliste aus Open Beauty Facts (${ix.n.toLocaleString('de-DE')}, Stand ${ix.at.split('-').reverse().join('.')}) · Daten: Open Database License · Fotos: CC BY-SA 3.0`;
    if (q.value.trim().length >= 2) search();
  }).catch((e) => { console.warn('Produktliste', e); });

  function itemHtml(r, i) {
    return `<button class="ps-item" data-pick="${i}">
        <div class="ps-img">${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</div>
        <div class="ps-txt"><strong>${esc(r.name || 'ohne Namen')}</strong><div class="ps-brand">${esc(r.brand || '')}${r.shared ? ' · <span class="badge wirkstoff">Gemeinsame Liste</span>' : ''}</div></div>
      </button>`;
  }

  async function search({ typing = false } = {}) {
    const term = q.value.trim();
    if (term.length < 2) { if (!typing) toast('Bitte Marke oder Namen eingeben'); results.innerHTML = ''; return; }
    if (local) {
      const m = await ps;
      const r = m.searchIndex(term);
      items = r.items;
      if (!items.length) {
        results.innerHTML = '<p class="hint">Nichts gefunden. Weniger Wörter probieren, z. B. nur die Marke oder einen Wortteil.</p>';
        return;
      }
      results.innerHTML = `<p class="small muted">${r.exact ? `${r.all} Treffer` : 'Keine genauen Treffer – ähnliche'}${r.all > items.length ? ` (die ersten ${items.length}, genauer suchen für weniger)` : ''} – das passende Produkt antippen:</p>
        <div class="ps-list">${items.map(itemHtml).join('')}</div>`;
      return;
    }
    if (typing) return; // Open Beauty Facts direkt nur auf Knopfdruck (höchstens 10 Suchen pro Minute)
    if (term === lastQuery && Date.now() - lastAt < 8000) return;
    lastQuery = term; lastAt = Date.now();
    q.blur();
    results.innerHTML = statusHtml('Suche in Open Beauty Facts …');
    try {
      items = (await searchOpenBeautyFacts(term)).filter((r) => r.ingredientsText); // nur mit Inhaltsstoffliste
    } catch (e) {
      console.warn(e);
      results.innerHTML = `<p class="hint">Die Suche hat nicht geklappt (${esc(e.message || String(e))}). Open Beauty Facts erlaubt nur wenige Suchen pro Minute – kurz warten und noch einmal versuchen.</p>`;
      return;
    }
    if (!items.length) {
      results.innerHTML = '<p class="hint">Nichts gefunden. Weniger Wörter probieren, z. B. nur die Marke und ein Wort aus dem Namen.</p>';
      return;
    }
    results.innerHTML = `<p class="small muted">${items.length} Treffer – das passende Produkt antippen:</p>
      <div class="ps-list">${items.map(itemHtml).join('')}</div>`;
  }
  let typeTimer = null;
  q.addEventListener('input', () => { clearTimeout(typeTimer); typeTimer = setTimeout(() => search({ typing: true }), 180); });

  el.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cand]');
    if (c) {
      const t = c.dataset.cand;
      const words = q.value.trim();
      q.value = words.toLowerCase().includes(t.toLowerCase()) ? words : `${words} ${t}`.trim();
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      let r = items[Number(pick.dataset.pick)];
      if (r.shared) {
        const { toDraft } = await import('./shared.js');
        closeSheet();
        const d = toDraft(r.shared);
        if (opts.barcode && !d.barcode) d.barcode = opts.barcode;
        opts.onPick?.(d, { text: 'Aus der gemeinsamen Produktliste übernommen. Kurz mit der Verpackung vergleichen.' });
        return;
      }
      if (r.ing !== undefined) {
        // aus der Liste: Inhaltsstoffe und Produktart bei Open Beauty Facts nachladen
        pick.disabled = true;
        pick.querySelector('.ps-brand').textContent = 'wird geladen …';
        try {
          const { lookupOpenBeautyFacts } = await import('./barcode.js');
          const d = await lookupOpenBeautyFacts(r.code);
          r = d.found ? { ...d, name: d.name || r.name, brand: d.brand || r.brand, code: r.code } : { name: r.name, brand: r.brand, code: r.code, ingredientsText: '' };
        } catch (err) {
          console.warn(err);
          r = { name: r.name, brand: r.brand, code: r.code, ingredientsText: '', offline: true };
        }
      }
      closeSheet();
      opts.onPick?.({
        name: r.name, brand: r.brand, ingredientsText: r.ingredientsText, type: r.type || '',
        barcode: opts.barcode || r.code || '', source: 'Open Beauty Facts (Suche)',
      }, r.ingredientsText
        ? { text: 'Über die Suche aus Open Beauty Facts übernommen. Bitte mit der Verpackung vergleichen – andere Größen oder Versionen können abweichen.' }
        : { warm: true, text: r.offline ? 'Inhaltsstoffe konnten gerade nicht geladen werden (keine Verbindung). Bitte die Liste fotografieren.' : 'Produkt gefunden, aber ohne Inhaltsstoffliste. Bitte die Liste fotografieren.' });
      return;
    }
    const b = e.target.closest('[data-ps]');
    if (!b) return;
    if (b.dataset.ps === 'cancel') closeSheet();
    if (b.dataset.ps === 'go') { q.blur(); search(); }
    if (b.dataset.ps === 'manual') { closeSheet(); opts.onManual?.(); }
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); q.blur(); search(); } });
  el.addEventListener('change', async (e) => {
    const inp = e.target.closest('input[data-photo]');
    if (!inp?.files?.[0]) return;
    cands.innerHTML = statusHtml('Text wird gelesen …');
    try {
      const ocr = await import('./ocr.js');
      const c = await ocr.fileToCanvas(inp.files[0], 1800);
      const { lines } = await ocr.recognize(c, (t) => { const s = cands.querySelector('.ocr-status span:last-child'); if (s) s.textContent = t; });
      const names = ocr.nameCandidates(lines);
      inp.value = '';
      if (!names.length) { cands.innerHTML = '<p class="hint">Kein Name erkannt – bitte eintippen oder näher ran fotografieren.</p>'; return; }
      q.value = names.slice(0, 2).map((l) => l.text).join(' ');
      cands.innerHTML = `<p class="small muted">Erkannt (antippen zum Hinzufügen):</p><div class="chips">${names.map((l) => `<button class="chip" data-cand="${esc(l.text)}">${esc(l.text)}</button>`).join('')}</div>`;
      search();
    } catch (err) {
      console.error(err);
      cands.innerHTML = `<p class="hint">Texterkennung hat nicht geklappt: ${esc(err.message || String(err))}</p>`;
    }
  });
  if (opts.query) search();
  else setTimeout(() => q.focus(), 300);
}
