// Local persistence (IndexedDB): imported instruments, their sample blobs, and setups.
// Nothing here leaves the device.

const DB_NAME = 'aumi-together';
const DB_VERSION = 1;
const STORES = ['instruments', 'blobs', 'setups', 'prefs'];

let dbPromise = null;
function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const store = (name) => ({
  get: (key) => tx(name, 'readonly', (s) => s.get(key)),
  put: (key, value) => tx(name, 'readwrite', (s) => { s.put(value, key); }),
  delete: (key) => tx(name, 'readwrite', (s) => { s.delete(key); }),
  keys: () => tx(name, 'readonly', (s) => s.getAllKeys()),
  values: () => tx(name, 'readonly', (s) => s.getAll()),
  putMany: (entries) => tx(name, 'readwrite', (s) => { for (const [k, v] of entries) s.put(v, k); }),
});

export const instrumentsStore = store('instruments');
export const blobStore = store('blobs');
export const setupsStore = store('setups');
export const prefsStore = store('prefs');

/** Persist an import: instrument JSON + sample bytes (as Blobs). */
export async function saveImport({ instruments, files = [] }) {
  if (files.length) await blobStore.putMany(files.map((f) => [f.key, new Blob([f.data])]));
  await instrumentsStore.putMany(instruments.map((i) => [i.id, i]));
}

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistence() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
