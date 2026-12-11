// Stockage local chiffré (T02) : IndexedDB + AES-GCM 256 avec une clé non exportable propre à l'appareil.
const DB_NAME = 'echl', DB_VERSION = 1;
let dbp, keyp;

function open() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => { r.result.createObjectStore('keys'); r.result.createObjectStore('data'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function req(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

function key() {
  if (!keyp) keyp = (async () => {
    let k = await req('keys', 'readonly', s => s.get('k1'));
    if (!k) {
      k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await req('keys', 'readwrite', s => s.put(k, 'k1'));
    }
    return k;
  })();
  return keyp;
}

export async function put(k, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(JSON.stringify(value)));
  await req('data', 'readwrite', s => s.put({ iv, ct }, k));
}

export async function get(k) {
  const v = await req('data', 'readonly', s => s.get(k));
  if (!v) return undefined;
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv }, await key(), v.ct);
    return JSON.parse(new TextDecoder().decode(pt));
  } catch { return undefined; }
}

export async function del(k) { await req('data', 'readwrite', s => s.delete(k)); }

export async function keys(prefix = '') {
  const all = await req('data', 'readonly', s => s.getAllKeys());
  return all.filter(k => String(k).startsWith(prefix));
}

/** Déconnexion : données et clé effacées, le contenu local devient illisible. */
export async function wipe() {
  await req('data', 'readwrite', s => s.clear());
  await req('keys', 'readwrite', s => s.clear());
  keyp = null;
}
