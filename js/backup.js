// Backup als TAR-Datei: backup.json (alle Einträge, Produkte, Einstellungen)
// plus jedes Foto als JPEG. TAR braucht keine Prüfsummen über die Fotos,
// deshalb muss nichts komplett in den Arbeitsspeicher geladen werden.

import { openDB, DB_VERSION, getAll, putMany } from './db.js';
import { APP_VERSION } from './version.js';

const FORMAT = 'gesichts-logbuch-backup';
const enc = new TextEncoder();

function tarHeader(name, size, mtimeMs) {
  const h = new Uint8Array(512);
  const put = (str, off, len) => h.set(enc.encode(str).subarray(0, len), off);
  put(name, 0, 100);
  put('0000644\0', 100, 8);
  put('0000000\0', 108, 8);
  put('0000000\0', 116, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  put(Math.floor(mtimeMs / 1000).toString(8).padStart(11, '0') + '\0', 136, 12);
  h.fill(32, 148, 156);
  h[156] = 48; // '0' = normale Datei
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function addEntry(parts, name, blob, mtime) {
  parts.push(tarHeader(name, blob.size, mtime));
  parts.push(blob);
  const pad = (512 - (blob.size % 512)) % 512;
  if (pad) parts.push(new Uint8Array(pad));
}

function photoExt(blob) {
  return blob?.type === 'image/png' ? 'png' : 'jpg';
}

export async function buildBackup() {
  await openDB();
  // Gesichtskarten fehlen bewusst: Die App berechnet sie aus den Fotos neu.
  const [days, sessions, feelings, products, kv, photos, pimples, suggestions] = await Promise.all(
    ['days', 'sessions', 'feelings', 'products', 'kv', 'photos', 'pimples', 'suggestions'].map((s) => getAll(s))
  );
  const now = Date.now();
  const manifest = {
    format: FORMAT,
    formatVersion: 1,
    dbVersion: DB_VERSION,
    appVersion: APP_VERSION,
    createdAt: new Date(now).toISOString(),
    stores: { days, sessions, feelings, products, pimples, suggestions, kv: kv.filter((r) => r.key !== 'lastBackupAt' && r.key !== 'mapRefImg') }, // Bild der Bezugskarte wird neu gebildet
    photos: [],
  };
  const files = [];
  for (const p of photos) {
    const { blob, thumb, ...meta } = p;
    const ext = photoExt(blob);
    const entry = { ...meta, file: blob ? `photos/${p.id}.${ext}` : null, thumbFile: thumb ? `thumbs/${p.id}.jpg` : null };
    manifest.photos.push(entry);
    if (blob) files.push([entry.file, blob, p.takenAt || now]);
    if (thumb) files.push([entry.thumbFile, thumb, p.takenAt || now]);
  }
  const parts = [];
  addEntry(parts, 'backup.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }), now);
  for (const [name, blob, t] of files) addEntry(parts, name, blob, t);
  parts.push(new Uint8Array(1024));
  const blob = new Blob(parts, { type: 'application/x-tar' });
  const d = new Date(now);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { blob, filename: `gesichts-logbuch-backup-${stamp}.tar`, counts: { photos: photos.length, sessions: sessions.length, products: products.length } };
}

export async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: 'application/x-tar' });
  if (navigator.canShare && navigator.share) {
    let can = false;
    try { can = navigator.canShare({ files: [file] }); } catch {}
    if (can) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (e) {
        if (e.name === 'AbortError') return 'aborted';
        console.warn('Teilen fehlgeschlagen, lade herunter', e);
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  return 'downloaded';
}

const dec = new TextDecoder();
function cstr(bytes) {
  const s = dec.decode(bytes);
  const i = s.indexOf('\0');
  return (i >= 0 ? s.slice(0, i) : s).trim();
}

export async function readBackup(file) {
  const entries = new Map();
  let off = 0;
  while (off + 512 <= file.size) {
    const h = new Uint8Array(await file.slice(off, off + 512).arrayBuffer());
    if (h.every((b) => b === 0)) break;
    const name = cstr(h.subarray(0, 100));
    const prefix = cstr(h.subarray(345, 500));
    const size = parseInt(cstr(h.subarray(124, 136)) || '0', 8);
    if (!Number.isFinite(size)) throw new Error('Backup-Datei ist beschädigt');
    const start = off + 512;
    entries.set(prefix ? `${prefix}/${name}` : name, file.slice(start, start + size));
    off = start + Math.ceil(size / 512) * 512;
  }
  const jsonBlob = entries.get('backup.json');
  if (!jsonBlob) throw new Error('Das ist keine Backup-Datei des Gesichts-Logbuchs');
  const manifest = JSON.parse(await jsonBlob.text());
  if (manifest.format !== FORMAT) throw new Error('Unbekanntes Backup-Format');
  return { manifest, entries };
}

// Stellt alles aus dem Backup wieder her. Vorhandene Einträge mit gleicher ID
// werden überschrieben, nichts wird gelöscht.
export async function restoreBackup(file, onProgress) {
  const { manifest, entries } = await readBackup(file);
  if (manifest.dbVersion > DB_VERSION) {
    throw new Error('Das Backup stammt aus einer neueren App-Version. Bitte erst die App aktualisieren.');
  }
  // Hier würden künftige Daten-Umbauten für ältere Backups stehen (dbVersion < DB_VERSION).
  const st = manifest.stores || {};
  for (const name of ['days', 'sessions', 'feelings', 'products', 'pimples', 'suggestions']) {
    if (Array.isArray(st[name]) && st[name].length) await putMany(name, st[name]);
  }
  if (Array.isArray(st.kv) && st.kv.length) await putMany('kv', st.kv);

  const photos = manifest.photos || [];
  let doneCount = 0;
  for (let i = 0; i < photos.length; i += 10) {
    const batch = [];
    for (const meta of photos.slice(i, i + 10)) {
      const { file: f, thumbFile, ...rest } = meta;
      const b = f ? entries.get(f) : null;
      const t = thumbFile ? entries.get(thumbFile) : null;
      if (!b) continue;
      batch.push({
        ...rest,
        blob: new Blob([b], { type: f.endsWith('.png') ? 'image/png' : 'image/jpeg' }),
        thumb: t ? new Blob([t], { type: 'image/jpeg' }) : null,
      });
    }
    if (batch.length) await putMany('photos', batch);
    doneCount += batch.length;
    onProgress?.(doneCount, photos.length);
  }
  return {
    photos: doneCount,
    sessions: (st.sessions || []).length,
    products: (st.products || []).length,
    createdAt: manifest.createdAt,
  };
}
