// Geführte Fotoserie: Die Kamera läuft live, MediaPipe Face Landmarker misst
// Kopfhaltung, Abstand und Licht. Sobald alles passt und das Bild ruhig ist,
// löst die App selbst ein echtes Foto aus (ImageCapture.takePhoto, ab iOS 18.4).
//
// Auflösung: Safari lehnt bei takePhoto() jede Fotogröße über dem Videobild ab
// (Kameratest iPhone 13, iOS 18.7: „setMaxPhotoDimensions failed“ / „Internal error“),
// das Video lässt sich aber auf 3024×4032 (12 MP) stellen.
// 3.2.2: Dauerhaft 12 MP machte die Vorschau auf dem iPhone 13 extrem träge (Auslöser und ✕
// reagierten nicht). Darum läuft die Vorschau in normaler Größe (1440×1920); nur im Moment des
// Fotos wird das Video kurz auf die volle Größe gestellt, ein Bild genommen und zurückgestellt.
// Klappt das nicht oder dauert es zu lange, merkt sich die App das für dieses Gerät und diese
// iOS-Version und nimmt das Foto wie in 2.1 (takePhoto in Vorschaugröße).
// Auf anderen Geräten: Bietet die Kamera echte Fotos größer als das Video an, wird das zuerst
// probiert (auf iPhone/iPad nicht – dort scheitert es laut Kameratest).

import { FaceLandmarker, FilesetResolver } from '../vendor/mediapipe/vision_bundle.js';
import { DISTANCE_OPTIONS } from './settings.js';
import { kvGet, kvSet } from './db.js';
import { processPhoto } from './photoproc.js';
import * as diag from './diag.js';
import { APP_VERSION } from './version.js';

const MODEL_LOCAL = new URL('../models/face_landmarker.task', import.meta.url).href;
const MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MODEL_CACHE = 'gl-model-v1';
const MODEL_CACHE_KEY = new URL('../models/__cache/face_landmarker.task', import.meta.url).href;
const WASM_BASE = new URL('../vendor/mediapipe/wasm', import.meta.url).href;

// 3.3: Toleranzen etwas großzügiger (vorher: Haltezeit 650 ms, Abstand ±0,07, vorne ±7°,
// Seiten ±10°, oben/unten ±7°). Ein unscharfes oder verwackeltes Foto fängt die Prüfung
// nach dem Auslösen ab (einmal neu aufnehmen).
const HOLD_MS = 450;        // so lange muss alles passen, bevor ausgelöst wird
const HOLD_MS_REAR = 350;   // Rückkamera: Bildschirm nicht zu sehen, darum kürzer
const GRACE_MS = 250;       // kurze Ausreißer (1–3 Messungen) setzen die Wartezeit nicht zurück
const SIZE_TOL = 0.09;      // erlaubte Abweichung der Gesichtsgröße
const SIDE_YAW = 35;        // Drehung für Seitenfotos in Grad (erlaubt etwa 23–47°)
const VERT_PITCH = 18;      // Neigung für Fotos von unten/oben in Grad
const TOL = { frontYaw: 9, sideYaw: 12, sidePitch: 16, vertPitch: 9, vertYaw: 12 }; // Grad
const REAR_SLACK = 4;       // Rückkamera: jeder Winkel so viel Grad großzügiger
const HOLD_SLACK = 3;       // passt es schon, darf es so viel Grad abweichen, ohne neu zu beginnen

const FRAME_MIN_PX = 6e6;   // ab dieser Videogröße wird das Videobild als Foto genommen
const VIDEO_MAX_PX = 5e7;   // größer wird das Video nie angefragt
const PREVIEW = { width: { ideal: 1920 }, height: { ideal: 1440 } }; // Vorschau (iPhone: 1440×1920)
const HIRES_GAIN = 1.5;     // Umschalten nur, wenn die volle Größe so viel mehr Bildpunkte hat
const HIRES_MAX_MS = 4000;  // länger = „langsam“ (nur vermerkt; abgeschaltet wird erst nach 2 Fehlern)
const DARK_BELOW = 40;      // Bild so dunkel, dass kein Gesicht gefunden wird
const STALL_MS = 2500;      // so lange kein neues Kamerabild → Kamera neu starten
const SHOT_TIMEOUT = 25000; // so lange darf ein Foto samt Aufbereitung höchstens dauern
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const BIG_GAIN = 1.15;      // echtes Foto nur, wenn es mindestens so viel größer ist als das Videobild
const BIG_MAX_FAILS = 2;    // nach so vielen Fehlversuchen wird es auf diesem Gerät nicht mehr probiert
const DETECT_SIDE = 960;    // Kantenlänge der Kopie für die Gesichtserkennung
const SHARP_RETRY = 0.5;    // Foto unschärfer als die Hälfte des Üblichen → einmal neu
const LIGHT_BELOW = 95;     // Gesicht dunkler → Bildschirm wird hell (Frontkamera)
const CAMERA_LABEL = { user: 'Frontkamera', environment: 'Rückkamera' };

export const ANGLE_DEF = {
  vorne: { title: 'Vorne', text: 'Gerade in die Kamera schauen', arrow: '' },
  links: { title: 'Linke Gesichtsseite', text: 'Kopf leicht nach rechts drehen', arrow: '→' },
  rechts: { title: 'Rechte Gesichtsseite', text: 'Kopf leicht nach links drehen', arrow: '←' },
  unten: { title: 'Von unten', text: 'Kinn leicht anheben', arrow: '↑' },
  oben: { title: 'Von oben', text: 'Kinn leicht senken', arrow: '↓' },
};

export const modelInfo = { source: null, delegate: null, error: null };

// ---------- Modell laden ----------
async function loadModelBytes(onStatus) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch {}
  if (cache) {
    const hit = await cache.match(MODEL_CACHE_KEY);
    if (hit) {
      const src = hit.headers.get('X-Model-Source');
      modelInfo.source = src ? `${src} (gespeichert)` : 'gespeichert';
      return new Uint8Array(await hit.arrayBuffer());
    }
  }
  let res = null, source = 'GitHub Pages';
  try {
    res = await fetch(MODEL_LOCAL, { cache: 'no-cache' });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || type.includes('text/html')) res = null;
  } catch { res = null; }
  if (!res) {
    source = 'Google (einmalig)';
    onStatus?.('Gesichtsmodell wird einmalig geladen (ca. 3,6 MB) …');
    try {
      res = await fetch(MODEL_REMOTE, { mode: 'cors' });
    } catch {
      throw new Error('Gesichtsmodell nicht erreichbar – Internetverbindung prüfen');
    }
    if (!res.ok) throw new Error(`Gesichtsmodell nicht ladbar (${res.status})`);
  }
  const ab = await res.arrayBuffer();
  if (cache) {
    try {
      await cache.put(MODEL_CACHE_KEY, new Response(ab.slice(0), {
        headers: { 'Content-Type': 'application/octet-stream', 'X-Model-Source': source },
      }));
    } catch {}
  }
  modelInfo.source = source;
  return new Uint8Array(ab);
}

let bytesPromise = null;
let filesetPromise = null;
function modelBytes(onStatus) {
  if (!bytesPromise) bytesPromise = loadModelBytes(onStatus).catch((e) => { bytesPromise = null; throw e; });
  return bytesPromise;
}
function fileset() {
  if (!filesetPromise) filesetPromise = FilesetResolver.forVisionTasks(WASM_BASE).catch((e) => { filesetPromise = null; throw e; });
  return filesetPromise;
}

// 3.9.1: Auf dem iPhone rechnet die Gesichtserkennung auf dem Prozessor (CPU) statt auf der Grafik (GPU).
// Alle Hänger der Aufnahme seit 3.6 fielen in den Moment, in dem eine GPU-Gesichtserkennung angelegt wurde,
// während die Kamera lief (05., 08., 09.12.: zweite Instanz beim ersten Foto; 10.12.: „Gesichtserkennung
// startet …“). Auf dem iPhone laufen Kamera und WebGL im selben Grafikprozess. Die MediaPipe-GPU-Ausgabe
// auf iOS-Safari gilt außerdem als unzuverlässig (MediaPipe-Issue #6142, iOS 18.7: falsche Ergebnisse,
// mit CPU richtig). Andere Geräte: weiter zuerst GPU.
async function createLandmarker(mode, onStatus) {
  const bytes = await modelBytes(onStatus);
  onStatus?.('Gesichtserkennung startet …');
  const t0 = performance.now();
  const fs = await fileset();
  const opts = (delegate, buf) => ({
    baseOptions: { modelAssetBuffer: buf, delegate },
    runningMode: mode,
    numFaces: 1,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
  const order = IS_IOS ? ['CPU', 'GPU'] : ['GPU', 'CPU'];
  let lm = null, used = null, firstErr = null;
  for (const d of order) {
    try { lm = await FaceLandmarker.createFromOptions(fs, opts(d, bytes.slice())); used = d; break; } catch (e) {
      console.warn(`Gesichtserkennung mit ${d} nicht nutzbar`, e);
      firstErr = firstErr || e;
    }
  }
  if (!lm) throw firstErr || new Error('Gesichtserkennung ließ sich nicht starten');
  modelInfo.delegate = used;
  const secs = (performance.now() - t0) / 1000;
  diag.log('kamera', `Gesichtserkennung (${mode === 'VIDEO' ? 'Aufnahme' : 'Karten'}) bereit nach ${secs.toFixed(1).replace('.', ',')} s (${used})`);
  return lm;
}

let landmarkerPromise = null;
// Gesichtserkennung neu aufbauen (z. B. wenn sie auf dem iPhone hängen bleibt)
export function resetLandmarker() {
  const old = landmarkerPromise;
  landmarkerPromise = null;
  old?.then((lm) => { try { lm.close(); } catch {} }).catch(() => {});
}
// (3.6 gab die Gesichtserkennung im Hintergrund frei – seit 3.7 nicht mehr: sie bleibt wie bis 3.5
// erhalten; das ständige Neu-Anlegen der GPU-Instanzen stand im Verdacht, die Aufnahme einfrieren zu lassen.)
export function loadLandmarker(onStatus) {
  if (!landmarkerPromise) {
    landmarkerPromise = createLandmarker('VIDEO', onStatus).catch((e) => {
      landmarkerPromise = null;
      modelInfo.error = e.message || String(e);
      throw e;
    });
  }
  return landmarkerPromise;
}

// Zweite Instanz für einzelne Fotos (Gesichtskarte)
let imageLandmarkerPromise = null;
export function releaseImageLandmarker() {
  const old = imageLandmarkerPromise;
  imageLandmarkerPromise = null;
  old?.then((lm) => { try { lm.close(); } catch {} }).catch(() => {});
}
export function loadImageLandmarker(onStatus) {
  if (!imageLandmarkerPromise) {
    imageLandmarkerPromise = createLandmarker('IMAGE', onStatus).catch((e) => {
      imageLandmarkerPromise = null;
      modelInfo.error = e.message || String(e);
      throw e;
    });
  }
  return imageLandmarkerPromise;
}

// ---------- Kopfhaltung aus den Gesichtspunkten ----------
// Gesichtsnormale aus Querachse (Wange 234 → Wange 454) und Längsachse
// (Stirn 10 → Kinn 152). z hat laut MediaPipe ungefähr den Maßstab von x.
// yaw > 0: Nase zeigt im (ungespiegelten) Kamerabild nach rechts,
// pitch > 0: Kinn angehoben.
function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
function len(a) { return Math.hypot(a.x, a.y, a.z); }
const DEG = 180 / Math.PI;

export function computePose(lm, W, H) {
  const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H, z: lm[i].z * W });
  const L = P(234), R = P(454), T = P(10), B = P(152);
  const xa = sub(R, L), ya = sub(B, T);
  let n = cross(xa, ya);
  const nl = len(n) || 1;
  n = { x: n.x / nl, y: n.y / nl, z: n.z / nl };
  if (n.z > 0) n = { x: -n.x, y: -n.y, z: -n.z }; // zur Kamera zeigend (kleineres z = näher)
  const yaw = Math.atan2(n.x, -n.z) * DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, -n.y))) * DEG;
  const e1 = P(33), e2 = P(263);
  let roll = Math.atan2(e2.y - e1.y, e2.x - e1.x) * DEG;
  if (roll > 90) roll -= 180;
  if (roll < -90) roll += 180;
  const size = len(xa) / Math.min(W, H);
  const cx = (L.x + R.x + T.x + B.x) / 4 / W;
  const cy = (L.y + R.y + T.y + B.y) / 4 / H;
  return { yaw, pitch, roll, size, cx, cy };
}

function matchAngle(angle, pose, ref, slack = 0) {
  const pr = pose.pitch - ref.pitch, k = slack;
  switch (angle) {
    case 'vorne': return Math.abs(pose.yaw) <= TOL.frontYaw + k && Math.abs(pr) <= ref.frontTol + k;
    case 'links': return Math.abs(pose.yaw + SIDE_YAW) <= TOL.sideYaw + k && Math.abs(pr) <= TOL.sidePitch + k;
    case 'rechts': return Math.abs(pose.yaw - SIDE_YAW) <= TOL.sideYaw + k && Math.abs(pr) <= TOL.sidePitch + k;
    case 'unten': return Math.abs(pr - VERT_PITCH) <= TOL.vertPitch + k && Math.abs(pose.yaw) <= TOL.vertYaw + k;
    case 'oben': return Math.abs(pr + VERT_PITCH) <= TOL.vertPitch + k && Math.abs(pose.yaw) <= TOL.vertYaw + k;
    default: return false;
  }
}

// Korrekturhinweis für den aktuellen Winkel. Rechts/links aus Sicht der Person.
function guideAngle(angle, pose, ref) {
  const pr = pose.pitch - ref.pitch;
  const turnRight = { text: 'Kopf etwas nach rechts drehen', arrow: '→' };
  const turnLeft = { text: 'Kopf etwas nach links drehen', arrow: '←' };
  const chinDown = { text: 'Kinn etwas senken', arrow: '↓' };
  const chinUp = { text: 'Kinn etwas anheben', arrow: '↑' };
  switch (angle) {
    case 'vorne':
      if (pose.yaw > TOL.frontYaw) return turnRight;
      if (pose.yaw < -TOL.frontYaw) return turnLeft;
      return pr > 0 ? chinDown : chinUp;
    case 'links':
      if (pose.yaw > -SIDE_YAW + TOL.sideYaw) return { text: 'Kopf weiter nach rechts drehen', arrow: '→' };
      if (pose.yaw < -SIDE_YAW - TOL.sideYaw) return { text: 'Etwas weniger drehen', arrow: '←' };
      return pr > 0 ? chinDown : chinUp;
    case 'rechts':
      if (pose.yaw < SIDE_YAW - TOL.sideYaw) return { text: 'Kopf weiter nach links drehen', arrow: '←' };
      if (pose.yaw > SIDE_YAW + TOL.sideYaw) return { text: 'Etwas weniger drehen', arrow: '→' };
      return pr > 0 ? chinDown : chinUp;
    case 'unten':
      if (Math.abs(pose.yaw) > TOL.vertYaw) return pose.yaw > 0 ? turnRight : turnLeft;
      if (pr < VERT_PITCH - TOL.vertPitch) return { text: 'Kinn weiter anheben', arrow: '↑' };
      return { text: 'Kinn etwas weniger anheben', arrow: '↓' };
    case 'oben':
      if (Math.abs(pose.yaw) > TOL.vertYaw) return pose.yaw > 0 ? turnRight : turnLeft;
      if (pr > -VERT_PITCH + TOL.vertPitch) return { text: 'Kinn weiter senken', arrow: '↓' };
      return { text: 'Kinn etwas weniger senken', arrow: '↑' };
    default:
      return { text: '', arrow: '' };
  }
}

// ---------- Oberfläche ----------
// opts: { angles, settings, pitchRef, hint, onPhoto(angle, blob, meta) → Promise<thumbUrl> }
// 3.6.1: Jeder Schritt eines Fotos wird sofort (synchron) vermerkt. Bleibt die App hängen,
// steht beim nächsten Öffnen im Protokoll, wo. Die volle Auflösung bleibt trotzdem an (Wunsch Laurits).
const SHOT_KEY = 'gl-foto-schritt';
const STEP_LABEL = {
  start: 'Start', 'hires-umschalten': 'Umschalten auf volle Auflösung', 'hires-warten': 'Warten auf das große Bild',
  'hires-bild': 'großes Bild nehmen', 'vorschau-zurueck': 'Zurückschalten auf Vorschau', vorschaubild: 'Vorschaubild nehmen', aufbereitung: 'Gesicht suchen und zuschneiden',
  'aufbereitung-verkleinern': 'Foto verkleinern', 'aufbereitung-erkennung': 'Gesichtspunkte auf dem Foto suchen',
  'aufbereitung-schaerfe': 'Schärfe messen', 'aufbereitung-zuschnitt': 'zuschneiden', 'aufbereitung-jpeg': 'als JPEG speichern',
  'zweiter-versuch': 'zweiter Versuch', speichern: 'Speichern',
};
function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} }
const camName = (f) => (f === 'environment' ? 'Rückkamera' : 'Frontkamera');
const dayFmt = (t) => new Date(t).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
// Ein Foto ist nicht fertig geworden (App hing oder wurde beendet) bzw. war sehr langsam
function noteStuck(info, why) {
  diag.log('foto', `${why}: ${info.angle}, ${camName(info.cam)}, Schritt „${STEP_LABEL[info.step] || info.step}“ (${dayFmt(info.t0 || info.t)}, ${info.v || '?'})`);
}

export function openCapture(opts) {
  // hing das letzte Foto?
  const stale = lsGet(SHOT_KEY);
  if (stale) { lsSet(SHOT_KEY, null); noteStuck(stale, 'Letztes Foto nicht fertig geworden'); }
  return new Promise((resolve) => runCapture(opts, resolve));
}

async function runCapture(opts, resolve) {
  const { settings, pitchRef, hint } = opts;
  const openedAt = Date.now();
  const all = [...opts.angles];
  const queue = [...opts.angles];
  const doneList = [];
  const targetSize = (DISTANCE_OPTIONS[settings.distance] || DISTANCE_OPTIONS.mittel).size;

  let facing = settings.camera === 'hinten' ? 'environment' : 'user';
  const rear = () => facing === 'environment';

  const root = document.createElement('div');
  root.className = 'cam';
  root.innerHTML = `
    <video class="mirror" playsinline muted autoplay></video>
    <canvas class="freeze" hidden></canvas>
    <div class="oval"></div>
    <div class="flash"></div>
    <div class="top">
      <button class="close" data-c="close" aria-label="Schließen">✕</button>
      <div class="steps"></div>
      <button class="camswitch" data-c="cam"></button>
    </div>
    <div class="metrics" hidden></div>
    <div class="msg"><div class="arrow"></div><div class="title"></div><div class="text"></div></div>
    <div class="bottom">
      <button class="side" data-c="skip">Überspringen</button>
      <button class="shutter" data-c="shoot" aria-label="Foto aufnehmen"></button>
      <span></span>
    </div>`;
  document.body.appendChild(root);
  document.body.classList.add('no-scroll');

  const $ = (s) => root.querySelector(s);
  const video = $('video'), oval = $('.oval'), shutter = $('.shutter'), metricsEl = $('.metrics');
  const elTitle = $('.msg .title'), elText = $('.msg .text'), elArrow = $('.msg .arrow');
  if (settings.showMetrics) metricsEl.hidden = false;

  let stream = null, track = null, landmarker = null, imageCapture = null;
  let running = true, busy = false, raf = 0, lastRun = 0, okSince = 0;
  let history = [], lastPose = null, lastPoseAt = 0, sessionFrontPitch = null, finished = false;
  const frameMode = () => video.videoWidth * video.videoHeight >= FRAME_MIN_PX;
  const detCanvas = document.createElement('canvas');
  const detCtx = detCanvas.getContext('2d');
  let lightOn = false, lastShot = null, starting = false, lastLm = null, badSince = 0;
  let switchT = null; // Zeiten beim Kamerawechsel (für die Messwerte)
  let detEma = 0; const detTimes = []; // Rechenzeit der Gesichtserkennung je Bild (3.9.1)
  let shotInfo = null; // laufendes Foto (3.6.1)
  function step(name) {
    if (!shotInfo) return;
    shotInfo.step = name;
    shotInfo.t = Date.now();
    lsSet(SHOT_KEY, shotInfo);
  }
  function endShot() { shotInfo = null; lsSet(SHOT_KEY, null); }
  // Wachhund: steht das Kamerabild still oder hängt die Gesichtserkennung, wird neu gestartet
  let lastFrameAt = performance.now(), lastLoopAt = 0, lastRestart = 0, detectErrors = 0;
  let noFaceSince = 0, lastLmReset = 0, darkAt = 0, dark = false;
  let sharpHist = {};
  kvGet('sharpHist', {}).then((h) => { sharpHist = h || {}; }).catch(() => {});
  // Großes Kamerafoto: je Kamera merken, ob es auf diesem Gerät (und dieser iOS-Version) klappt
  let photoMax = null, bigPhoto = {};
  const bigReady = kvGet('bigPhoto', {}).then((b) => {
    bigPhoto = b || {};
    let changed = false;
    for (const k of Object.keys(bigPhoto)) {
      const e = bigPhoto[k];
      if (e.ua !== navigator.userAgent) { delete bigPhoto[k]; changed = true; }           // nach Update neu probieren
      else if (e.state === 'trying') { e.state = 'fail'; e.crashed = true; changed = true; } // letzter Versuch nicht zu Ende
    }
    if (changed) kvSet('bigPhoto', bigPhoto).catch(() => {});
  }).catch(() => {});
  // Volle Auflösung nur beim Foto: je Kamera merken, ob das Umschalten auf diesem Gerät klappt
  let hires = {};
  kvGet('hiresGrab', {}).then((h) => {
    hires = h || {};
    // nach iOS- oder App-Update neu probieren (3.4.2: frühere „langsam“/„aus“-Vermerke verworfen)
    for (const k of Object.keys(hires)) if (hires[k].ua !== navigator.userAgent || hires[k].ver !== APP_VERSION) delete hires[k];
  }).catch(() => {});
  function hiresUsable() {
    const e = hires[facing];
    return !e || e.state === 'ok' || e.state === 'langsam' || (e.state === 'open' && (e.fails || 0) < 2);
  }
  function markHires(state, ms, dims) {
    const e = hires[facing] && hires[facing].ua === navigator.userAgent ? hires[facing] : { ua: navigator.userAgent, fails: 0 };
    e.ver = APP_VERSION;
    if (state === 'error') { e.fails = (e.fails || 0) + 1; e.state = e.fails >= 2 ? 'fail' : 'open'; }
    else { e.state = state; e.fails = 0; }
    e.ms = Math.round(ms);
    if (dims) { e.w = dims[0]; e.h = dims[1]; }
    hires[facing] = e;
    kvSet('hiresGrab', hires).catch(() => {});
  }

  function bigUsable() {
    if (IS_IOS || !imageCapture || !photoMax) return false;
    const e = bigPhoto[facing];
    return !e || e.state === 'ok' || (e.state !== 'fail' && (e.fails || 0) < BIG_MAX_FAILS);
  }
  async function markBig(state, dims) {
    const e = bigPhoto[facing] && bigPhoto[facing].ua === navigator.userAgent ? bigPhoto[facing] : { ua: navigator.userAgent, fails: 0 };
    if (state === 'error') { e.fails = (e.fails || 0) + 1; e.state = e.fails >= BIG_MAX_FAILS ? 'fail' : 'open'; }
    else e.state = state;
    if (dims) { e.w = dims[0]; e.h = dims[1]; }
    bigPhoto[facing] = e;
    try { await kvSet('bigPhoto', bigPhoto); } catch {}
  }
  // 3.7: Die fertigen Fotos wertet dieselbe Gesichtserkennung aus wie das Live-Bild (VIDEO-Modus,
  // Zeitstempel immer steigend). Bis 3.6 lief dafür eine zweite GPU-Instanz (IMAGE-Modus); genau bei
  // diesem Schritt fror die App mehrmals mit schwarzem Bild ein (Protokolle 08. und 09.12.).
  let lastTs = 0;
  const nextTs = () => (lastTs = Math.max(lastTs + 1, Math.round(performance.now())));
  const photoLm = { detect: (c) => (landmarker ? landmarker.detectForVideo(c, nextTs()) : null) };
  const procStep = (n) => step(n);

  const small = document.createElement('canvas');
  const sctx = small.getContext('2d', { willReadFrequently: true });

  function current() { return queue[0]; }

  function renderSteps() {
    $('.steps').innerHTML = all.map((a) => {
      const cls = doneList.some((d) => d.angle === a) ? 'done' : a === current() ? 'cur' : '';
      return `<span class="step ${cls}">${ANGLE_DEF[a].title.replace(' Gesichtsseite', '')}</span>`;
    }).join('');
  }

  function setMsg(text, arrow = '') {
    const a = current();
    elTitle.textContent = a ? ANGLE_DEF[a].title : '';
    elText.textContent = text;
    elText.style.visibility = text ? 'visible' : 'hidden';
    elArrow.textContent = arrow;
  }

  function setRing(p) { shutter.style.setProperty('--p', String(Math.round(p))); }

  function refs() {
    const p = sessionFrontPitch ?? pitchRef ?? 0;
    const calibrated = sessionFrontPitch != null || pitchRef != null;
    return { pitch: p, frontTol: calibrated ? 11 : 16 };
  }

  function close(result = 'closed') {
    if (!running) return;
    if (shotInfo) {
      const info = shotInfo;
      endShot();
      const secs = Math.round((Date.now() - info.t0) / 1000);
      if (secs >= 8) noteStuck(info, `Aufnahme nach ${secs} s während des Fotos ${result === 'hidden' ? 'verlassen' : 'geschlossen'}`);
      else diag.log('foto', `Aufnahme während des Fotos ${result === 'hidden' ? 'verlassen' : 'geschlossen'} (${info.angle}, Schritt „${STEP_LABEL[info.step] || info.step}“, ${secs} s)`);
    }
    else if (queue.length && result !== 'done') {
      // 3.8: Aufnahme ohne fertige Serie beendet → was war zu sehen? (z. B. Kamera hängt vor dem Foto)
      const now = performance.now();
      const ago = (t) => (t ? `${String(Math.round((now - t) / 100) / 10).replace('.', ',')} s` : 'nie');
      diag.log('kamera', `Aufnahme nach ${Math.round((Date.now() - openedAt) / 1000)} s ${result === 'hidden' ? 'verlassen' : 'geschlossen'}, `
        + `${doneList.length} von ${all.length} Fotos – zuletzt „${elText.textContent || '–'}“, Kamerabild vor ${ago(lastFrameAt)}, `
        + `Gesicht erkannt vor ${ago(lastPoseAt)}, Erkennung ${landmarker ? 'bereit' : 'nicht geladen'}${busy ? ', beschäftigt' : ''}`);
    }
    running = false;
    cancelAnimationFrame(raf);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('resize', fitOval);
    stream?.getTracks().forEach((t) => t.stop());
    root.remove();
    document.body.classList.remove('no-scroll');
    resolve({ result, captured: doneList.map((d) => d.angle) });
  }

  function onVis() { if (document.hidden) close('hidden'); }
  document.addEventListener('visibilitychange', onVis);

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    const c = b.dataset.c;
    if (c === 'close' || c === 'finish') close(finished ? 'done' : 'closed');
    else if (c === 'skip') skip();
    else if (c === 'cam') switchCamera();
    else if (c === 'shoot') {
      const pose = performance.now() - lastPoseAt < 600 ? lastPose : null;
      shoot(current(), pose, true);
    }
  });

  renderSteps();
  setMsg(hint || '');

  // ---------- Kamera ----------
  // Vorschau in normaler Größe (4:3); die volle Größe gibt es nur im Moment des Fotos
  async function startCamera() {
    starting = true;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null; track = null; imageCapture = null; photoMax = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, ...PREVIEW },
        audio: false,
      });
    } catch (e) {
      starting = false;
      diag.log('kamera', `Start ${facing} fehlgeschlagen: ${diag.errText(e)}`);
      setMsg('Kein Kamerazugriff. In den iPhone-Einstellungen Kamera für diese App erlauben.');
      shutter.disabled = true;
      return false;
    }
    if (!running) { stream.getTracks().forEach((t) => t.stop()); starting = false; return false; }
    track = stream.getVideoTracks()[0];
    video.classList.toggle('mirror', !rear());
    root.classList.toggle('rear', rear());
    $('.camswitch').textContent = rear() ? CAMERA_LABEL.user : CAMERA_LABEL.environment;
    video.srcObject = stream;
    try { await video.play(); } catch {}
    if (typeof ImageCapture !== 'undefined') {
      try { imageCapture = new ImageCapture(track); } catch (e) { console.warn('ImageCapture', e); }
    }
    // Bietet die Kamera echte Fotos deutlich größer als das Video an? (nicht auf iPhone/iPad)
    if (!IS_IOS && imageCapture?.getPhotoCapabilities) {
      try {
        const pc = await withTimeout(imageCapture.getPhotoCapabilities(), 3000);
        const w = pc?.imageWidth?.max || 0, h = pc?.imageHeight?.max || 0;
        const vs = track.getSettings?.() || {};
        const vpx = (video.videoWidth || vs.width || 0) * (video.videoHeight || vs.height || 0);
        if (vpx && w * h > BIG_GAIN * vpx) photoMax = { w, h };
      } catch (e) { console.warn('Fotogrößen', e); }
    }
    await bigReady;
    if (!running) { starting = false; return false; } // inzwischen geschlossen
    {
      const ts = track.getSettings?.() || {}, tc = track.getCapabilities?.() || {};
      const r2 = (v) => Math.round(v * 100) / 100;
      const zoom = ts.zoom != null ? `Zoom ${r2(ts.zoom)}${tc.zoom ? ` (${r2(tc.zoom.min)}–${r2(tc.zoom.max)})` : ''}` : (tc.zoom ? `Zoom ? (${r2(tc.zoom.min)}–${r2(tc.zoom.max)})` : 'Zoom –');
      const fps = ts.frameRate ? `, ${Math.round(ts.frameRate)} fps` : '';
      diag.log('kamera', `${rear() ? 'Rückkamera' : 'Frontkamera'} gestartet: ${video.videoWidth}×${video.videoHeight}${fps}, ${zoom}${track.label ? `, „${track.label}“` : ''}`);
    }
    lastFrameAt = performance.now();
    watchFrames();
    starting = false;
    return true;
  }

  // jedes neue Kamerabild vermerken (für den Wachhund)
  let frameCb = false;
  function watchFrames() {
    if (frameCb || !video.requestVideoFrameCallback) return;
    frameCb = true;
    const cb = () => { lastFrameAt = performance.now(); if (running) video.requestVideoFrameCallback(cb); else frameCb = false; };
    video.requestVideoFrameCallback(cb);
  }
  let lastVideoTime = -1;
  async function restartCamera(reason) {
    if (busy || starting || switching || finished) return;
    busy = true;
    lastRestart = performance.now();
    okSince = 0; badSince = 0; history = []; setRing(0);
    setMsg('Kamera hängt – wird neu gestartet …');
    diag.log('kamera', `${reason} – Kamera neu gestartet (${rear() ? 'Rückkamera' : 'Frontkamera'})`);
    try { await startCamera(); await firstFrame(); } finally { lastFrameAt = performance.now(); busy = false; }
  }
  async function restartLandmarker(reason) {
    lastLmReset = performance.now();
    diag.log('kamera', `${reason} – Gesichtserkennung neu gestartet`);
    const was = landmarker;
    landmarker = null;
    resetLandmarker();
    try { landmarker = await loadLandmarker(); } catch (e) { diag.log('kamera', `Gesichtserkennung: ${diag.errText(e)}`); landmarker = was; }
    detectErrors = 0;
  }
  // mittlere Helligkeit des Erkennungsbildes (Mitte)
  function frameBrightness() {
    const sw = 24, sh = 32;
    if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
    sctx.drawImage(detCanvas, detCanvas.width * 0.2, detCanvas.height * 0.15, detCanvas.width * 0.6, detCanvas.height * 0.7, 0, 0, sw, sh);
    const d = sctx.getImageData(0, 0, sw, sh).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return sum / (sw * sh);
  }

  // Letztes Bild unscharf stehen lassen, bis die andere Kamera ihr erstes Bild liefert
  // (statt eines schwarzen oder eingefrorenen Bildes)
  const freeze = $('.freeze');
  function showFreeze() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const k = Math.min(1, 480 / Math.max(vw, vh));
    freeze.width = Math.round(vw * k); freeze.height = Math.round(vh * k);
    try { freeze.getContext('2d').drawImage(video, 0, 0, freeze.width, freeze.height); } catch { return; }
    freeze.classList.toggle('mirror', video.classList.contains('mirror'));
    freeze.hidden = false;
  }
  function hideFreeze() { freeze.hidden = true; freeze.width = freeze.height = 0; }
  function firstFrame() {
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (!done) { done = true; resolve(); } };
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => fin());
      else video.addEventListener('playing', fin, { once: true });
      setTimeout(fin, 3000);
    });
  }

  let switching = false;
  async function switchCamera() {
    if (finished || switching) return;
    switching = true;
    const t0 = performance.now();
    switchT = { t0, done: false };
    setMsg('Kamera wird gewechselt …');
    showFreeze();
    // laufendes Foto oder Einrichten abwarten
    for (let i = 0; i < 100 && (busy || starting); i++) await new Promise((r) => setTimeout(r, 50));
    const t1 = performance.now();
    busy = true;
    facing = rear() ? 'user' : 'environment';
    okSince = 0; badSince = 0; history = []; lastPose = null; setRing(0);
    lightOn = false; root.classList.remove('light');
    Promise.resolve().then(() => opts.onCamera?.(facing)).catch(() => {}); // Einstellung nebenbei speichern
    setMsg(rear() ? 'Rückkamera: Handy mit der Rückseite zum Gesicht halten' : 'Frontkamera');
    await startCamera();
    const t2 = performance.now();
    await firstFrame();
    const t3 = performance.now();
    hideFreeze();
    switchT = { t0, done: true, wait: Math.round(t1 - t0), gum: Math.round(t2 - t1), frame: Math.round(t3 - t2), total: Math.round(t3 - t0), face: null };
    diag.log('kamera', `Wechsel ${switchT.total} ms (warten ${switchT.wait}, Kamera ${switchT.gum}, Bild ${switchT.frame})`);
    busy = false;
    switching = false;
  }

  // Ovale Hilfslinie so groß wie das Gesicht beim Zielabstand (Video füllt den Bildschirm)
  function fitOval() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const W = root.clientWidth, H = root.clientHeight;
    const s = Math.max(W / vw, H / vh);
    const faceCss = targetSize * Math.min(vw, vh) * s;
    oval.style.maxWidth = 'none';
    oval.style.width = `${Math.round(Math.min(W * 0.92, faceCss * 1.17))}px`;
  }
  video.addEventListener('loadedmetadata', fitOval);
  video.addEventListener('resize', fitOval);
  window.addEventListener('resize', fitOval);

  if (!(await startCamera())) return;

  // Gesichtserkennung laden. 3.9.1: Dauert es ungewöhnlich lange, Hinweis zeigen – auslösen geht auch ohne.
  setMsg('Gesichtserkennung wird geladen …');
  const lmT0 = performance.now();
  const slowTimer = setTimeout(() => {
    if (!running || landmarker) return;
    setMsg('Gesichtserkennung braucht ungewöhnlich lange – du kannst schon selbst auslösen.');
    diag.log('kamera', 'Gesichtserkennung nach 10 s noch nicht bereit');
  }, 10000);
  try {
    landmarker = await loadLandmarker((s) => setMsg(s));
    if (!running) return;
    const waited = performance.now() - lmT0;
    if (waited > 10000) diag.log('kamera', `Gesichtserkennung erst nach ${Math.round(waited / 1000)} s bereit`);
    setMsg(ANGLE_DEF[current()]?.text || '', ANGLE_DEF[current()]?.arrow || '');
  } catch (e) {
    console.warn(e);
    landmarker = null;
    diag.log('kamera', `Gesichtserkennung nicht verfügbar: ${diag.errText(e)}`);
    setMsg('Automatische Führung nicht verfügbar – bitte selbst auslösen.');
    metricsEl.textContent = `Fehler: ${modelInfo.error || e.message}`;
  } finally { clearTimeout(slowTimer); }

  // ---------- Bildmessung ----------
  function measureImage(lm, W, H) {
    const sw = 180, sh = Math.max(1, Math.round(180 * H / W));
    if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
    sctx.drawImage(video, 0, 0, sw, sh);
    let minx = 1, maxx = 0, miny = 1, maxy = 0;
    for (const i of [10, 152, 234, 454, 1, 33, 263, 61, 291]) {
      minx = Math.min(minx, lm[i].x); maxx = Math.max(maxx, lm[i].x);
      miny = Math.min(miny, lm[i].y); maxy = Math.max(maxy, lm[i].y);
    }
    const padX = (maxx - minx) * 0.18, padY = (maxy - miny) * 0.12;
    const x0 = Math.max(0, Math.floor((minx + padX) * sw)), x1 = Math.min(sw, Math.ceil((maxx - padX) * sw));
    const y0 = Math.max(0, Math.floor((miny + padY) * sh)), y1 = Math.min(sh, Math.ceil((maxy - padY) * sh));
    const w = x1 - x0, h = y1 - y0;
    if (w < 5 || h < 5) return { brightness: 0, sharpness: 0 };
    const d = sctx.getImageData(x0, y0, w, h).data;
    const Y = new Float32Array(w * h);
    let sum = 0;
    for (let i = 0, j = 0; i < d.length; i += 4, j++) { Y[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += Y[j]; }
    let ls = 0, ls2 = 0, n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const k = y * w + x;
        const v = 4 * Y[k] - Y[k - 1] - Y[k + 1] - Y[k - w] - Y[k + w];
        ls += v; ls2 += v * v; n++;
      }
    }
    const mean = n ? ls / n : 0;
    return { brightness: sum / (w * h), sharpness: n ? ls2 / n - mean * mean : 0 };
  }

  function isStable(now) {
    // 3.9.1: Fenster wächst mit dem Messtakt (auf der CPU kommen weniger Messungen pro Sekunde)
    const win = Math.max(450, 3.5 * Math.max(70, 2 * detEma));
    history = history.filter((h) => now - h.t < win);
    if (history.length < 4 || now - history[0].t < 280) return false;
    const last = history[history.length - 1], lim = rear() ? 0.022 : 0.016; // vorher 0.012
    return history.every((h) => Math.hypot(h.x - last.x, h.y - last.y) < lim);
  }

  function showMetrics(pose, img, stable) {
    if (!settings.showMetrics) return;
    const r = refs();
    const f = (v, d = 0) => (v >= 0 ? '+' : '') + v.toFixed(d);
    metricsEl.textContent =
      `Abstand  ${pose.size.toFixed(2)} (Ziel ${targetSize.toFixed(2)})\n` +
      `Drehung  ${f(pose.yaw)}°   Neigung ${f(pose.pitch - r.pitch)}°\n` +
      `Kippen   ${f(pose.roll)}°   Licht ${img.brightness.toFixed(0)}\n` +
      `Schärfe  ${img.sharpness.toFixed(0)}   ${stable ? 'ruhig' : 'bewegt'}\n` +
      `Modell   ${modelInfo.delegate || '–'}  Video ${video.videoWidth}×${video.videoHeight}\n` +
      `Foto     ${bigUsable() ? `Kamerafoto bis ${photoMax.w}×${photoMax.h}, sonst ` : ''}${frameMode() ? `Videobild ${video.videoWidth}×${video.videoHeight}` : `${hiresUsable() ? 'Videobild voll, sonst ' : ''}${imageCapture ? 'Kamerafoto' : 'Videobild'}`} · Vorschau ${video.videoWidth}×${video.videoHeight}${hires[facing]?.ms ? ` · Umschalten ${hires[facing].ms} ms (${hires[facing].state})` : ''}` +
      `${lightOn ? '   Licht an' : ''}` +
      (lastShot ? `\nLetztes  ${lastShot.w}×${lastShot.h}, Schärfe ${Math.round(lastShot.sharp)}${lastShot.ref ? ` (üblich ${Math.round(lastShot.ref)})` : ''}` : '') +
      (switchT?.done ? `\nWechsel  ${switchT.total} ms: warten ${switchT.wait} · Kamera ${switchT.gum} · Bild ${switchT.frame}${switchT.face != null ? ` · Gesicht ${switchT.face}` : ''}` : '');
  }

  // ---------- Schleife ----------
  function loop() {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastLoopAt > 1000) lastFrameAt = now; // App war im Hintergrund – nicht als Hänger zählen
    lastLoopAt = now;
    if (!landmarker || busy || finished || starting || switching || !current()) return;
    if (!video.requestVideoFrameCallback) { // ohne Bild-Rückmeldung: an der Videozeit erkennen
      if (video.currentTime !== lastVideoTime) { lastVideoTime = video.currentTime; lastFrameAt = now; }
    }
    if (now - lastFrameAt > STALL_MS && now - lastRestart > 8000) { restartCamera(`Kamerabild stand ${Math.round((now - lastFrameAt) / 100) / 10} s still`); return; }
    if (video.readyState < 2) return;
    // 3.9.1: höchstens etwa die Hälfte der Zeit rechnen (auf der CPU braucht ein Bild länger)
    if (now - lastRun < Math.max(70, 2 * detEma)) return;
    lastRun = now;
    let res;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const k = Math.min(1, DETECT_SIDE / Math.max(vw, vh));
    const dw = Math.round(vw * k), dh = Math.round(vh * k);
    if (detCanvas.width !== dw || detCanvas.height !== dh) { detCanvas.width = dw; detCanvas.height = dh; }
    detCtx.drawImage(video, 0, 0, dw, dh);
    const td = performance.now();
    try {
      res = landmarker.detectForVideo(detCanvas, nextTs()); detectErrors = 0;
      const dt = performance.now() - td;
      detEma = detEma ? 0.8 * detEma + 0.2 * dt : dt;
      if (detTimes.length < 40) {
        detTimes.push(dt);
        if (detTimes.length === 40) {
          const t = [...detTimes].sort((a, b) => a - b);
          diag.log('kamera', `Gesichtserkennung je Bild: ${Math.round(t[20])} ms (höchstens ${Math.round(t[39])} ms, ${modelInfo.delegate || '?'})`);
        }
      }
    } catch (e) {
      console.warn(e);
      if (++detectErrors === 15) { setMsg('Gesichtserkennung hängt – wird neu gestartet …'); restartLandmarker(`Erkennung 15× fehlgeschlagen (${diag.errText(e)})`); }
      return;
    }
    evaluate(res, now);
  }

  function evaluate(res, now) {
    const W = video.videoWidth, H = video.videoHeight;
    const lm = res?.faceLandmarks?.[0];
    if (!lm || !W || !H) {
      okSince = 0; badSince = 0; history = []; lastPose = null;
      oval.classList.remove('ok'); setRing(0);
      if (!noFaceSince) noFaceSince = now;
      if (now - darkAt > 400) { darkAt = now; dark = frameBrightness() < DARK_BELOW; }
      if (dark && !rear() && !lightOn) { lightOn = true; root.classList.add('light'); }
      // lange kein Gesicht, obwohl das Bild hell genug ist: Erkennung einmal neu aufbauen
      if (!dark && now - noFaceSince > 8000 && now - lastLmReset > 30000) restartLandmarker('8 s kein Gesicht gefunden');
      if (dark) setMsg(rear() ? 'Zu dunkel – kein Gesicht zu erkennen. Zum Licht drehen oder Licht anmachen' : 'Zu dunkel – kein Gesicht zu erkennen. Mehr Licht');
      else setMsg(rear() ? 'Kein Gesicht im Bild – Rückseite des Handys zum Gesicht drehen' : 'Gesicht in den Rahmen halten');
      return;
    }
    noFaceSince = 0;
    const pose = computePose(lm, W, H);
    const img = measureImage(lm, W, H);
    if (switchT?.done && switchT.face == null) switchT.face = Math.round(now - switchT.t0);
    history.push({ t: now, x: lm[1].x, y: lm[1].y });
    const stable = isStable(now);
    const ref = refs();
    lastPose = { ...pose, brightness: img.brightness, sharpness: img.sharpness, pitchRef: ref.pitch, videoW: W, videoH: H };
    lastLm = { lm, aspect: W / H };
    lastPoseAt = now;
    showMetrics(pose, img, stable);

    // Frontkamera im Dunkeln: Bildschirm um das Oval wird weiß und leuchtet das Gesicht an
    if (!rear() && !lightOn && img.brightness < LIGHT_BELOW) { lightOn = true; root.classList.add('light'); }

    // Rückkamera: Bildschirm ist nicht zu sehen, darum großzügigere Grenzen für Abstand und Lage.
    // Passt es schon (okSince), gelten etwas weitere Grenzen – kleines Wackeln bricht nicht ab.
    const rr = rear(), hold = okSince ? 1 : 0;
    const sizeTol = SIZE_TOL + 0.02 * hold;
    const slack = (rr ? REAR_SLACK : 0) + HOLD_SLACK * hold;
    let problem = null, arrow = '', matched = null;
    if (window.innerWidth > window.innerHeight * 1.05) problem = 'Handy hochkant halten';
    else if (rr ? pose.size < 0.2 : pose.size < targetSize - sizeTol) problem = 'Etwas näher heran';
    else if (rr ? pose.size > 0.75 : pose.size > targetSize + sizeTol) problem = 'Etwas weiter weg';
    else if (Math.abs(pose.cx - 0.5) > (rr ? 0.28 : 0.15 + 0.02 * hold) || Math.abs(pose.cy - 0.47) > (rr ? 0.28 : 0.17 + 0.02 * hold)) problem = 'Gesicht in die Mitte';
    else if (Math.abs(pose.roll) > (rr ? 13 : 9 + 2 * hold)) problem = 'Kopf gerade halten, nicht zur Seite neigen';
    else if (img.brightness < (rr ? 50 : 70)) problem = 'Zu dunkel – mehr Licht';
    else if (img.brightness > 225) problem = 'Zu hell – weniger direktes Licht';
    if (!problem) {
      matched = matchAngle(current(), pose, ref, slack) ? current() : (queue.find((a) => matchAngle(a, pose, ref, slack)) || null);
      if (!matched) { const g = guideAngle(current(), pose, ref); problem = g.text; arrow = g.arrow; }
    }
    if (!problem && !stable) problem = 'Stillhalten …';

    if (problem) {
      // ein kurzer Ausreißer (z. B. eine ungenaue Messung) setzt die Wartezeit nicht gleich zurück
      if (okSince && (!badSince || now - badSince < GRACE_MS)) { if (!badSince) badSince = now; return; }
      okSince = 0; badSince = 0; oval.classList.remove('ok'); setRing(0);
      setMsg(problem, arrow);
      return;
    }
    badSince = 0;
    if (!okSince) okSince = now;
    const p = Math.min(1, (now - okSince) / (rr ? HOLD_MS_REAR : HOLD_MS));
    oval.classList.add('ok');
    setRing(p * 100);
    if (!settings.autoShutter) { setRing(100); setMsg('Passt – jetzt auslösen'); return; }
    setMsg('Stillhalten …');
    if (p >= 1) shoot(matched, lastPose, false);
  }

  // Videobild in voller Auflösung als Leinwand (kein Umweg über JPEG).
  // Ist die Leinwand für den Browser zu groß, bleibt sie leer → null.
  function grabFrameCanvas() {
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    const g = c.getContext('2d');
    if (g && c.width && c.height) {
      g.drawImage(video, 0, 0);
      if (g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0) return c;
    }
    c.width = 0; c.height = 0;
    return null;
  }

  function nextFrames(n) {
    return new Promise((resolve) => {
      let left = n;
      const step = () => {
        if (--left <= 0 || !running) { resolve(); return; }
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(step); else requestAnimationFrame(step);
      };
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(step); else requestAnimationFrame(step);
      setTimeout(resolve, 1500); // falls keine Bilder kommen
    });
  }
  async function waitUntil(fn, ms) {
    const t0 = performance.now();
    while (!fn()) {
      if (performance.now() - t0 > ms) throw new Error('Zeitüberschreitung');
      await new Promise((r) => setTimeout(r, 40));
    }
  }


  // Helligkeit und Farbe im Gesicht (bzw. in der Bildmitte) – zum Vergleich vor/nach dem Umschalten
  const statC = document.createElement('canvas');
  statC.width = 24; statC.height = 24;
  const statG = statC.getContext('2d', { willReadFrequently: true });
  function lightStats(src) {
    const W = src.videoWidth || src.width, H = src.videoHeight || src.height;
    if (!W || !H) return null;
    let x0 = 0.3, y0 = 0.3, x1 = 0.7, y1 = 0.7;
    const lm = lastLm?.lm;
    if (lm && performance.now() - lastPoseAt < 1500) {
      x0 = Math.min(lm[234].x, lm[454].x); x1 = Math.max(lm[234].x, lm[454].x);
      y0 = lm[10].y; y1 = lm[152].y;
      const dx = (x1 - x0) * 0.2, dy = (y1 - y0) * 0.15;
      x0 += dx; x1 -= dx; y0 += dy; y1 -= dy;
    }
    try {
      statG.drawImage(src, x0 * W, y0 * H, Math.max(1, (x1 - x0) * W), Math.max(1, (y1 - y0) * H), 0, 0, 24, 24);
      const d = statG.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4;
      r /= n; g /= n; b /= n;
      return { y: 0.299 * r + 0.587 * g + 0.114 * b, rg: r / Math.max(1, g), bg: b / Math.max(1, g) };
    } catch { return null; }
  }
  function lightClose(a, ref) {
    if (!a || !ref || ref.y < 5) return true;
    return a.y > 0.8 * ref.y && a.y < 1.25 * ref.y && Math.abs(a.rg - ref.rg) < 0.08 * ref.rg && Math.abs(a.bg - ref.bg) < 0.1 * ref.bg;
  }
  const fmtL = (a) => (a ? `Hell ${Math.round(a.y)}, R/G ${a.rg.toFixed(2)}, B/G ${a.bg.toFixed(2)}` : '–');

  // Video kurz auf die volle Größe stellen, warten bis Belichtung und Farbe wieder wie in der
  // Vorschau sind, ein Bild nehmen, zurückstellen → { canvas, method } oder null.
  // 3.4.2: Weicht das Licht danach noch ab, wird das Vorschaubild genommen (gleiches Licht wie die
  // anderen Fotos ist wichtiger als die Auflösung).
  async function grabHires() {
    if (!track || !hiresUsable()) return null;
    const cap = track.getCapabilities?.() || {};
    let mw = cap.width?.max || 0, mh = cap.height?.max || 0;
    if (mw * mh > VIDEO_MAX_PX) { const k = Math.sqrt(VIDEO_MAX_PX / (mw * mh)); mw = Math.floor(mw * k); mh = Math.floor(mh * k); }
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || mw * mh < HIRES_GAIN * vw * vh) return null;
    const ref = lightStats(video);
    const pre = grabFrameCanvas(); // Vorschaubild als Ersatz
    const t0 = performance.now();
    let c = null, err = null, st = null, waited = 0;
    try {
      step('hires-umschalten');
      await withTimeout(track.applyConstraints({ width: { ideal: mw }, height: { ideal: mh } }), 3000);
      step('hires-warten');
      await waitUntil(() => video.videoWidth * video.videoHeight >= 0.8 * mw * mh, 3000);
      await nextFrames(3);
      // bis zu 1,5 s warten, bis Helligkeit/Farbe ruhig sind und zur Vorschau passen
      const until = performance.now() + 1500;
      let prev = null;
      for (;;) {
        await nextFrames(1);
        waited++;
        st = lightStats(video);
        const calm = prev && st && Math.abs(st.y - prev.y) < 0.03 * prev.y + 1 && Math.abs(st.rg - prev.rg) < 0.015 && Math.abs(st.bg - prev.bg) < 0.015;
        if ((calm && lightClose(st, ref)) || performance.now() > until) break;
        prev = st;
      }
      step('hires-bild');
      c = grabFrameCanvas();
    } catch (e) {
      err = e;
      console.warn('Volle Auflösung', e);
      if (c) { c.width = 0; c.height = 0; }
      c = null;
    }
    const ms = performance.now() - t0;
    // 3.6.2: Zurückschalten abwarten, bis die Kamera wieder Vorschaubilder liefert – erst danach
    // weiterrechnen. Auf dem iPhone läuft die Kamera im selben Grafikprozess wie Canvas und
    // Gesichtserkennung; lief beides gleichzeitig, fror die App nachts mit schwarzem Bild ein
    // (Protokoll 08.12.: hängen geblieben bei „Gesicht suchen und zuschneiden“).
    step('vorschau-zurueck');
    const tb = performance.now();
    try {
      await withTimeout(track.applyConstraints(PREVIEW), 3000);
      await waitUntil(() => video.videoWidth && video.videoWidth * video.videoHeight <= 1.2 * vw * vh, 3000);
      await nextFrames(2);
    } catch (e) {
      console.warn('Vorschau zurück', e);
      if (running) diag.log('kamera', `Vorschau zurückstellen: ${diag.errText(e)}`);
    }
    const back = performance.now() - tb;
    if (back > 2500 && running) diag.log('kamera', `Zurückschalten auf Vorschau langsam: ${Math.round(back)} ms`);
    if (!c) {
      markHires('error', ms);
      diag.log('foto', `Volle Auflösung fehlgeschlagen (${Math.round(ms)} ms): ${diag.errText(err || 'leeres Bild')}`);
      return pre ? { canvas: pre, method: 'frame' } : null;
    }
    markHires(ms > HIRES_MAX_MS ? 'langsam' : 'ok', ms, [c.width, c.height]);
    const got = lightStats(c);
    if (!lightClose(got, ref)) {
      diag.log('foto', `Licht nach dem Umschalten anders (vorher ${fmtL(ref)}, danach ${fmtL(got)}) – Vorschaubild genommen`);
      c.width = 0; c.height = 0;
      if (pre) return { canvas: pre, method: 'frame-licht' };
      return null;
    }
    if (pre) { pre.width = 0; pre.height = 0; }
    if (ms > HIRES_MAX_MS) diag.log('foto', `Volle Auflösung langsam: ${Math.round(ms)} ms`);
    return { canvas: c, method: 'frame-hires' };
  }

  async function capturePhoto() {
    if (frameMode()) {
      const c = grabFrameCanvas();
      if (c) return { src: c, method: 'frame' };
    }
    const h = await grabHires();
    if (h) return { src: h.canvas, method: h.method };
    step('vorschaubild');
    // iPhone: kein takePhoto() mehr – das iPhone bearbeitet Kamerafotos anders (Licht/Farben)
    // als das Videobild der übrigen Fotos; gleiche Größe wie die Vorschau ohnehin
    if (imageCapture && !IS_IOS) {
      try { return { src: await imageCapture.takePhoto(), method: 'takePhoto' }; } catch (e) { console.warn('takePhoto', e); diag.log('foto', `takePhoto: ${diag.errText(e)}`); }
    }
    const c = grabFrameCanvas();
    if (c) return { src: c, method: 'frame' };
    throw new Error('Kein Bild von der Kamera');
  }

  // Echtes Foto in der größten angebotenen Größe; null, wenn es nicht klappt oder nicht größer ist
  async function takeBigPhoto(hint) {
    const videoPx = video.videoWidth * video.videoHeight;
    await markBig('trying');
    let proc;
    try {
      const blob = await withTimeout(imageCapture.takePhoto({ imageWidth: photoMax.w, imageHeight: photoMax.h }), 10000);
      if (video.paused) video.play().catch(() => {});
      proc = await processPhoto(blob, photoLm, hint, procStep);
    } catch (e) {
      console.warn('großes Foto', e);
      if (video.paused) video.play().catch(() => {});
      await markBig('error');
      return null;
    }
    if (proc.full[0] * proc.full[1] < BIG_GAIN * videoPx) { await markBig('fail', proc.full); return null; } // kein Gewinn
    await markBig('ok', proc.full);
    return proc;
  }

  async function takeAndProcess() {
    const flash = $('.flash');
    flash.classList.add('on');
    setTimeout(() => flash.classList.remove('on'), 60);
    const hint = performance.now() - lastPoseAt < 600 ? lastLm : null;
    if (bigUsable()) {
      const proc = await takeBigPhoto(hint);
      if (proc) return { method: 'takePhoto', proc };
    }
    const r = await capturePhoto();
    if (video.paused) video.play().catch(() => {});
    step('aufbereitung');
    const proc = await processPhoto(r.src, photoLm, hint, procStep);
    if (r.src instanceof HTMLCanvasElement) { r.src.width = 0; r.src.height = 0; } // Speicher freigeben
    return { method: r.method, proc };
  }

  async function shoot(angle, pose, manual) {
    if (busy || !angle || finished) return;
    busy = true;
    okSince = 0;
    setRing(0);
    setMsg('Foto wird gespeichert …');
    shotInfo = { angle, cam: facing, manual: !!manual, v: APP_VERSION, t0: Date.now() };
    step('start');
    let shot, meta;
    try {
      shot = await withTimeout(takeAndProcess(), SHOT_TIMEOUT);
      // Prüfen am fertigen Foto: Passt die Kopfdrehung noch (Bewegung beim Auslösen)?
      // Ist es deutlich unschärfer als die letzten Fotos derselben Kamera und desselben Winkels?
      const key = `${facing}_${angle}`;
      const hist = sharpHist[key] || [];
      const ref = hist.length >= 5 ? median(hist) : null;
      const check = (s) => {
        s.moved = false;
        if (s.proc.lm && pose) {
          const pp = computePose(s.proc.lm, s.proc.full[0], s.proc.full[1]);
          s.photoYaw = pp.yaw;
          // nur der Betrag: ob Foto und Video gleich gespiegelt sind, ist nicht sicher
          s.moved = Math.abs(Math.abs(pp.yaw) - Math.abs(pose.yaw)) > 15;
        }
        s.blurry = !!(s.proc.face && ref && s.proc.sharp < SHARP_RETRY * ref);
        return s.moved || s.blurry;
      };
      let retried = false;
      if (running && check(shot)) {
        setMsg(shot.moved ? 'Bewegt – noch einmal, stillhalten' : 'Etwas unscharf – noch einmal, stillhalten');
        await new Promise((r) => setTimeout(r, 350));
        step('zweiter-versuch');
        const second = await withTimeout(takeAndProcess(), SHOT_TIMEOUT);
        check(second);
        retried = true;
        const better = (a, b) => (a.moved !== b.moved ? !a.moved : a.proc.sharp > b.proc.sharp);
        if (better(second, shot)) shot = second;
      }
      if (shot.proc.face) {
        hist.push(shot.proc.sharp);
        while (hist.length > 20) hist.shift();
        sharpHist[key] = hist;
        kvSet('sharpHist', sharpHist).catch(() => {});
      }
      const p = shot.proc;
      lastShot = { w: p.width, h: p.height, sharp: p.sharp, ref };
      // Gesichtspunkte vom Foto auf den Zuschnitt umrechnen (Ersatz, falls die Karte sie nicht findet)
      let lmCrop = null;
      if (p.lm && p.full) {
        const [W, H] = p.full, [x0, y0, cw, ch] = p.crop || [0, 0, W, H];
        lmCrop = new Array(468 * 3);
        for (let i = 0; i < 468; i++) {
          lmCrop[3 * i] = Math.round(((p.lm[i].x * W - x0) / cw) * 1e5) / 1e5;
          lmCrop[3 * i + 1] = Math.round(((p.lm[i].y * H - y0) / ch) * 1e5) / 1e5;
          lmCrop[3 * i + 2] = Math.round((p.lm[i].z * W / cw) * 1e5) / 1e5;
        }
      }
      meta = {
        lmCrop,
        method: shot.method, manual, autoGuided: !!landmarker, targetSize, camera: facing,
        photoW: p.full[0], photoH: p.full[1], crop: p.crop, faceWidthPx: p.faceW, faceFrom: p.faceFrom,
        sharpness: p.sharp, sharpnessRef: ref, retried, moved: !!shot.moved, photoYaw: round1(shot.photoYaw), screenLight: lightOn,
        ...(pose ? {
          yaw: round1(pose.yaw), pitch: round1(pose.pitch), pitchRef: round1(pose.pitchRef), roll: round1(pose.roll),
          faceSize: round3(pose.size), centerX: round3(pose.cx), centerY: round3(pose.cy),
          brightnessVideo: Math.round(pose.brightness), sharpnessVideo: Math.round(pose.sharpness),
          videoW: pose.videoW, videoH: pose.videoH,
        } : {}),
      };
    } catch (e) {
      console.error(e);
      diag.log('foto', `${angle} (${rear() ? 'Rückkamera' : 'Frontkamera'}${manual ? ', von Hand' : ''}) fehlgeschlagen bei „${STEP_LABEL[shotInfo?.step] || '?'}“: ${diag.errText(e)}`);
      setMsg('Foto fehlgeschlagen: ' + (e.message || e));
      endShot();
      busy = false;
      return;
    }
    if (!running) { endShot(); return; } // Aufnahme wurde inzwischen geschlossen – Foto verwerfen
    const secs = shotInfo ? Math.round((Date.now() - shotInfo.t0) / 100) / 10 : null;
    diag.log('foto', `${angle} ${rear() ? 'Rückkamera' : 'Frontkamera'}${manual ? ', von Hand' : ''}: ${meta.method} ${meta.photoW}×${meta.photoH}, Gesicht ${meta.faceFrom || 'nicht gefunden'}, Schärfe ${Math.round(meta.sharpness)}${meta.retried ? ', 2. Versuch' : ''}${secs != null ? `, ${String(secs).replace('.', ',')} s` : ''}`);
    if (!running) { endShot(); return; }
    step('speichern');
    if (angle === 'vorne' && pose && !manual) sessionFrontPitch = pose.pitch;
    try {
      const url = await withTimeout(opts.onPhoto(angle, shot.proc.blob, meta), SHOT_TIMEOUT);
      doneList.push({ angle, url, w: shot.proc.width, h: shot.proc.height, full: shot.proc.full });
      queue.splice(queue.indexOf(angle), 1);
    } catch (e) {
      console.error(e);
      diag.log('foto', `${angle}: Speichern fehlgeschlagen: ${diag.errText(e)}`);
      setMsg('Speichern fehlgeschlagen: ' + (e.message || e));
      endShot();
      busy = false;
      return;
    }
    endShot();
    history = [];
    renderSteps();
    if (!queue.length) finish();
    else setMsg(ANGLE_DEF[current()].text, ANGLE_DEF[current()].arrow);
    // kurze Pause, damit nicht sofort das nächste Foto auslöst
    setTimeout(() => { busy = false; }, 450);
  }

  function skip() {
    if (busy || finished) return;
    queue.shift();
    okSince = 0; history = [];
    renderSteps();
    if (!queue.length) finish();
    else setMsg(ANGLE_DEF[current()].text, ANGLE_DEF[current()].arrow);
  }

  function finish() {
    finished = true;
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((t) => t.stop());
    $('.bottom').remove();
    $('.msg').remove();
    $('.camswitch')?.remove();
    root.classList.remove('light');
    oval.remove();
    const panel = document.createElement('div');
    panel.className = 'done-panel';
    const last = doneList[doneList.length - 1];
    panel.innerHTML = doneList.length
      ? `<div style="font-size:22px;font-weight:700">Fertig</div>
         <div class="thumbs">${doneList.map((d) => `<div class="thumb"><img src="${d.url}" alt=""><span class="tlabel">${ANGLE_DEF[d.angle].title.replace(' Gesichtsseite', '')}</span></div>`).join('')}</div>
         <div class="done-info">${CAMERA_LABEL[facing]} · Foto ${last.full[0]}×${last.full[1]}${last.w !== last.full[0] || last.h !== last.full[1] ? `, Gesicht ${last.w}×${last.h}` : ''}</div>
         <button class="btn primary block" data-c="finish">Schließen</button>`
      : `<div style="font-size:20px;font-weight:700;margin-bottom:12px">Keine Fotos aufgenommen</div>
         <button class="btn primary block" data-c="finish">Schließen</button>`;
    root.appendChild(panel);
  }

  raf = requestAnimationFrame(loop);
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung')), ms))]);
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b), n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
}
function round1(v) { return v == null ? null : Math.round(v * 10) / 10; }
function round3(v) { return v == null ? null : Math.round(v * 1000) / 1000; }
