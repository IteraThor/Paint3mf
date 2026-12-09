// The artwork library, kept in the browser (IndexedDB) so it is still there next visit.
// A record: {id, name, svg, created, map: {hex: 0 | "base" | "#rrggbb"}, source: null |
// {blob, name, type, colors, maxPixels, orig: string[], removed: Uint8Array, color: string[]}}.
// Storage can be unavailable (private window, blocked site data): then the library lasts only as
// long as the page.

const DB_NAME = "vectorizer";
const STORE = "library";

let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function run(mode, fn) {
  return db().then(
    (d) =>
      d &&
      new Promise((resolve) => {
        try {
          const tx = d.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req?.result);
          tx.onerror = tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export const loadAll = async () => (await run("readonly", (s) => s.getAll())) || [];
export const save = (record) => run("readwrite", (s) => s.put(record));
export const remove = (id) => run("readwrite", (s) => s.delete(id));
