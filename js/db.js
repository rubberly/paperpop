// Tiny IndexedDB helper. Everything stays on the user's device.
const NAME = 'paperpop', VERSION = 1;
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(NAME, VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('pops')) d.createObjectStore('pops', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'n' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

async function run(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

// All calls swallow errors (private mode, blocked storage) so the app still works.
const safe = (p, fallback) => p.catch(() => fallback);

export const db = {
  put: (store, val, key) => safe(run(store, 'readwrite', s => s.put(val, key))),
  get: (store, key) => safe(run(store, 'readonly', s => s.get(key))),
  all: (store) => safe(run(store, 'readonly', s => s.getAll()), []),
  del: (store, key) => safe(run(store, 'readwrite', s => s.delete(key))),
};
