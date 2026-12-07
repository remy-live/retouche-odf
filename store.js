// Petit stockage local (IndexedDB) : polices importées et document en cours
// de transfert entre la page d'accueil et l'éditeur complet.

const DB_NAME = 'retouche-odf';
let dbPromise = null;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('fonts', { keyPath: 'id' });
      req.result.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run(storeName, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = action(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = (key) => run('kv', 'readonly', (s) => s.get(key));
export const set = (key, value) => run('kv', 'readwrite', (s) => s.put(value, key));
export const remove = (key) => run('kv', 'readwrite', (s) => s.delete(key));

export const allFonts = () => run('fonts', 'readonly', (s) => s.getAll());
export const putFont = (font) => run('fonts', 'readwrite', (s) => s.put(font));
export const deleteFont = (id) => run('fonts', 'readwrite', (s) => s.delete(id));
