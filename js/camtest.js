// Kameratest: prüft, welche Fotogrößen Safari auf diesem iPhone wirklich liefert,
// und zeigt alles als Text zum Kopieren. Macht pro Kamera einige Testfotos.

import { blobDims } from './photoproc.js';
import { kvGet, kvSet } from './db.js';

const CANDIDATES = [[4032, 3024], [3024, 4032], [4032, 2268], [3840, 2160], [3264, 2448], [1920, 1440], [1440, 1920]];

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`keine Antwort nach ${ms / 1000} s`)), ms))]);
}

const range = (r) => (r && typeof r === 'object' && 'max' in r ? `${r.min ?? '?'}–${r.max}` : r == null ? '–' : JSON.stringify(r));
const errText = (e) => `${e?.name || 'Fehler'}: ${e?.message || e}`.slice(0, 120);

async function shot(ic, settings, label, log) {
  const t0 = performance.now();
  try {
    const blob = await withTimeout(settings ? ic.takePhoto(settings) : ic.takePhoto(), 8000);
    const d = await blobDims(blob);
    const ms = Math.round(performance.now() - t0);
    log(`  ${label.padEnd(16)} → ${d.w}×${d.h}  ${Math.round(blob.size / 1024)} KB  ${ms} ms`);
    return { label, settings, w: d.w, h: d.h };
  } catch (e) {
    log(`  ${label.padEnd(16)} → ${errText(e)}`);
    return null;
  }
}

async function testCamera(facing, video, log) {
  log(`\n■ ${facing === 'user' ? 'Frontkamera' : 'Rückkamera'}`);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
  } catch (e) { log(`  Kamera: ${errText(e)}`); return null; }
  const track = stream.getVideoTracks()[0];
  video.classList.toggle('mirror', facing === 'user');
  video.srcObject = stream;
  try { await video.play(); } catch {}
  await new Promise((r) => setTimeout(r, 1200)); // Kamera anlaufen lassen
  const st = track.getSettings?.() || {};
  const caps = track.getCapabilities?.() || {};
  log(`  Gerät: ${track.label || '?'}`);
  log(`  Video: ${st.width}×${st.height} @ ${Math.round(st.frameRate || 0)} fps`);
  log(`  möglich: Breite ${range(caps.width)}, Höhe ${range(caps.height)}`);
  const results = [];
  if (typeof ImageCapture === 'undefined') {
    log('  ImageCapture gibt es hier nicht');
  } else {
    const ic = new ImageCapture(track);
    let pc = null;
    try {
      pc = await withTimeout(ic.getPhotoCapabilities(), 5000);
      log(`  Foto möglich: Breite ${range(pc.imageWidth)}, Höhe ${range(pc.imageHeight)}`);
    } catch (e) { log(`  Foto-Fähigkeiten: ${errText(e)}`); }
    try {
      const ps = await withTimeout(ic.getPhotoSettings(), 5000);
      log(`  Foto-Einstellung: ${ps.imageWidth}×${ps.imageHeight}`);
    } catch (e) { log(`  Foto-Einstellung: ${errText(e)}`); }
    results.push(await shot(ic, null, 'ohne Größe', log));
    const list = [...CANDIDATES];
    if (caps.width?.max && caps.height?.max) list.unshift([caps.width.max, caps.height.max]);
    if (pc?.imageWidth?.max && pc?.imageHeight?.max && !(pc.imageWidth.max === caps.width?.max && pc.imageHeight.max === caps.height?.max)) list.unshift([pc.imageWidth.max, pc.imageHeight.max]);
    for (const [w, h] of list) {
      results.push(await shot(ic, { imageWidth: w, imageHeight: h }, `${w}×${h}`, log));
    }
    // Video selbst auf die größte Auflösung stellen, dann ohne Größe auslösen
    if (caps.width?.max && caps.height?.max) {
      try {
        await withTimeout(track.applyConstraints({ width: { ideal: caps.width.max }, height: { ideal: caps.height.max } }), 5000);
        await new Promise((r) => setTimeout(r, 1200));
        const s2 = track.getSettings();
        log(`  Video auf Maximum: ${s2.width}×${s2.height} @ ${Math.round(s2.frameRate || 0)} fps`);
        const r = await shot(new ImageCapture(track), null, 'großes Video', log);
        if (r) results.push({ ...r, mode: 'video-max' });
      } catch (e) { log(`  Video auf Maximum: ${errText(e)}`); }
    }
  }
  stream.getTracks().forEach((t) => t.stop());
  const ok = results.filter(Boolean);
  const best = ok.sort((a, b) => b.w * b.h - a.w * a.h)[0] || null;
  log(best ? `  → größtes Foto: ${best.w}×${best.h} (${best.label})` : '  → kein Foto möglich');
  return best;
}

export async function openCameraTest() {
  const root = document.createElement('div');
  root.className = 'cam camtest';
  root.innerHTML = `
    <video class="mirror" playsinline muted autoplay></video>
    <div class="top"><button class="close" data-c="close" aria-label="Schließen">✕</button><div class="steps"><span class="step cur">Kameratest</span></div><div style="width:44px"></div></div>
    <div class="ct-panel">
      <div class="ct-status">Läuft … Handy ruhig halten, beide Kameras machen ein paar Testfotos (ca. 1 Minute).</div>
      <pre class="ct-log"></pre>
      <div class="ct-buttons"><button class="btn block" data-c="copy" disabled>Ergebnis kopieren</button></div>
    </div>`;
  document.body.appendChild(root);
  const video = root.querySelector('video');
  const pre = root.querySelector('.ct-log');
  const lines = [];
  const log = (s) => { lines.push(s); pre.textContent = lines.join('\n'); pre.scrollTop = pre.scrollHeight; };
  let closed = false;
  root.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-c]')?.dataset.c;
    if (c === 'close') {
      closed = true;
      video.srcObject?.getTracks?.().forEach((t) => t.stop());
      root.remove();
    } else if (c === 'copy') {
      try { await navigator.clipboard.writeText(lines.join('\n')); e.target.textContent = 'Kopiert – jetzt im Chat einfügen'; } catch { e.target.textContent = 'Kopieren ging nicht – bitte Screenshot'; }
    }
  });
  log(`Skincare Kameratest · ${new Date().toLocaleString('de-DE')}`);
  log(navigator.userAgent.replace(/^Mozilla\/5\.0 /, ''));
  try {
    const ps = await kvGet('photoSize', {});
    for (const [k, v] of Object.entries(ps || {})) log(`Bisher eingerichtet (${k === 'user' ? 'vorne' : 'hinten'}): ${v.w ? `${v.w}×${v.h}` : 'Standard'}${v.log?.length ? ` · ${v.log.join(' · ')}` : ''}`);
  } catch {}
  const out = {};
  for (const facing of ['user', 'environment']) {
    if (closed) return;
    out[facing] = await testCamera(facing, video, log);
  }
  if (closed) return;
  try { await kvSet('camtest', { at: Date.now(), result: out, log: lines }); } catch {}
  root.querySelector('.ct-status').textContent = 'Fertig. „Ergebnis kopieren“ und im Chat einfügen – oder Screenshot.';
  root.querySelector('[data-c=copy]').disabled = false;
}
