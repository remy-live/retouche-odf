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

// ---------- Historique des documents ouverts (Drive et ordinateur) ----------

const sameEntry = (a, b) => a.source === b.source && (a.source === 'drive' ? a.id === b.id : a.name === b.name);

export const history = async () => (await get('history')) || [];

/** entry : { source: 'drive', id, name } ou { source: 'local', name, handle }. */
export async function addHistory(entry) {
  const list = (await history()).filter((e) => !sameEntry(e, entry));
  await set('history', [{ ...entry, time: Date.now() }, ...list].slice(0, 12));
}

// ---------- Dossiers de l'ordinateur ajoutés au navigateur de fichiers ----------

export const localFolders = async () => (await get('localFolders')) || [];

export async function addLocalFolder(handle) {
  const list = await localFolders();
  for (const f of list) if (await f.handle.isSameEntry(handle)) return f;
  const folder = { key: crypto.randomUUID(), name: handle.name, handle };
  await set('localFolders', [...list, folder]);
  return folder;
}

export async function removeLocalFolder(key) {
  await set('localFolders', (await localFolders()).filter((f) => f.key !== key));
}
