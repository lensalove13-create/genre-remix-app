const DB_NAME = "genre-flip";
const DB_VERSION = 1;
const STORE = "remixes";
const MAX_ITEMS = 8;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open history storage."));
  });
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function listRemixes() {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, "readonly");
    const items = await reqToPromise(tx.objectStore(STORE).getAll());
    return (items || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } finally {
    db.close();
  }
}

export async function saveRemix(entry) {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    await reqToPromise(store.put(entry));
    const all = await reqToPromise(store.getAll());
    const sorted = (all || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const extra = sorted.slice(MAX_ITEMS);
    for (const item of extra) {
      await reqToPromise(store.delete(item.id));
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return entry;
  } finally {
    db.close();
  }
}

export async function deleteRemix(id) {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, "readwrite");
    await reqToPromise(tx.objectStore(STORE).delete(id));
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
