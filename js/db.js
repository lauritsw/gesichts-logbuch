// IndexedDB-Speicher. Alles bleibt auf dem Gerät.
// Ändert sich der Aufbau der Daten, wird DB_VERSION erhöht und unten eine
// Migration ergänzt. Migrationen bauen vorhandene Daten um, sie löschen nichts.

const DB_NAME = 'gesichts-logbuch';
export const DB_VERSION = 3;

export const STORES = ['days', 'sessions', 'photos', 'feelings', 'products', 'kv', 'maps', 'pimples', 'suggestions'];

const MIGRATIONS = {
  1(db) {
    db.createObjectStore('days', { keyPath: 'date' });
    const s = db.createObjectStore('sessions', { keyPath: 'id' });
    s.createIndex('date', 'date');
    const p = db.createObjectStore('photos', { keyPath: 'id' });
    p.createIndex('session', 'sessionId');
    p.createIndex('date', 'date');
    const f = db.createObjectStore('feelings', { keyPath: 'id' });
    f.createIndex('date', 'date');
    const pr = db.createObjectStore('products', { keyPath: 'id' });
    pr.createIndex('barcode', 'barcode');
    db.createObjectStore('kv', { keyPath: 'key' });
  },
  // Version 2: Gesichtskarten (aus den Fotos berechenbar) und angetippte Pickel
  2(db) {
    const m = db.createObjectStore('maps', { keyPath: 'sessionId' });
    m.createIndex('date', 'date');
    const p = db.createObjectStore('pimples', { keyPath: 'id' });
    p.createIndex('firstDate', 'firstDate');
  },
  // Version 3: Vorschläge der automatischen Erkennung (offen, bestätigt, abgelehnt)
  3(db) {
    const s = db.createObjectStore('suggestions', { keyPath: 'id' });
    s.createIndex('session', 'sessionId');
    s.createIndex('date', 'date');
  },
  // 4(db, tx) { ... }  ← spätere Versionen hier ergänzen
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      const tx = req.transaction;
      for (let v = e.oldVersion + 1; v <= DB_VERSION; v++) {
        if (MIGRATIONS[v]) MIGRATIONS[v](db, tx);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('IndexedDB-Upgrade blockiert (anderes Fenster offen?)');
  });
  return dbPromise;
}

function reqP(r) {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('Transaktion abgebrochen'));
  });
}

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}

export async function getAllByIndex(store, index, value) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).getAll(value));
}

// nur die Schlüssel (ohne Fotos zu laden)
export async function getAllKeysByIndex(store, index, value) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).getAllKeys(value));
}

export async function count(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).count());
}

export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return txDone(tx);
}

export async function putMany(store, values) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return txDone(tx);
}

export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return txDone(tx);
}

// Sitzungen (Datum_Tageszeit), zu denen es noch Fotos gibt – ohne die Fotos selbst zu laden
export async function photoSessionIds() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const out = new Set();
    const req = db.transaction('photos').objectStore('photos').index('session').openKeyCursor(null, 'nextunique');
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out); return; }
      out.add(c.key);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// Anzahl Fotos je Sitzung (nur Schlüssel, ohne die Fotos zu laden)
export async function photoCountsBySession() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const out = new Map();
    const req = db.transaction('photos').objectStore('photos').index('session').openKeyCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out); return; }
      out.set(c.key, (out.get(c.key) || 0) + 1);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// Schlüssel-Wert-Speicher für Einstellungen und Kleinkram
export async function kvGet(key, fallback = null) {
  const row = await get('kv', key);
  return row ? row.value : fallback;
}

export async function kvSet(key, value) {
  return put('kv', { key, value });
}
