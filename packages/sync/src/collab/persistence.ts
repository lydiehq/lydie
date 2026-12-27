// Device-local storage of document bodies as Yjs updates, so an opened document works offline and
// an edit made offline survives a restart and syncs later. Every update (local and remote) is
// appended; `replace` compacts them into one. `dirty` marks documents with local edits the server
// has not acknowledged yet, so they can be pushed without being opened again.
export type YjsPersistence = {
  // Everything stored for a document, oldest first (apply in order; order does not matter to Yjs).
  load(docId: string): Promise<Uint8Array[]>;
  append(docId: string, update: Uint8Array): Promise<void>;
  // Replaces everything stored for the document with one merged state.
  replace(docId: string, state: Uint8Array): Promise<void>;
  // Forgets the document (access revoked, purged).
  clear(docId: string): Promise<void>;
  setDirty(docId: string, dirty: boolean): Promise<void>;
  // Documents with unacknowledged local edits.
  dirty(): Promise<string[]>;
  // Documents with anything stored.
  stored(): Promise<string[]>;
};

export function createMemoryYjsPersistence(): YjsPersistence & {
  readonly docs: Map<string, Uint8Array[]>;
} {
  const docs = new Map<string, Uint8Array[]>();
  const dirtySet = new Set<string>();
  return {
    docs,
    async load(docId) {
      return [...(docs.get(docId) ?? [])];
    },
    async append(docId, update) {
      const list = docs.get(docId) ?? [];
      list.push(update);
      docs.set(docId, list);
    },
    async replace(docId, state) {
      docs.set(docId, [state]);
    },
    async clear(docId) {
      docs.delete(docId);
      dirtySet.delete(docId);
    },
    async setDirty(docId, dirty) {
      if (dirty) dirtySet.add(docId);
      else dirtySet.delete(docId);
    },
    async dirty() {
      return [...dirtySet];
    },
    async stored() {
      return [...new Set([...docs.keys(), ...dirtySet])];
    },
  };
}

// IndexedDB, for the web app (any browser; OPFS is taken by the SQLite database). One database per
// hosted user: `name` should come from `hostedDatabaseName`.
export function createIndexedDbYjsPersistence(name: string): YjsPersistence {
  let opened: Promise<IDBDatabase> | null = null;
  let current: IDBDatabase | null = null;
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${name}-yjs`, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const updates = db.createObjectStore("updates", { autoIncrement: true });
        updates.createIndex("doc", "doc");
        db.createObjectStore("dirty");
      };
      request.onsuccess = () => {
        const db = request.result;
        // The browser let go of it (its storage process ended, the disk was full).
        db.onclose = () => {
          if (current === db) opened = null;
        };
        current = db;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      // The next call tries again instead of failing for good.
      opened = null;
      throw error;
    }));

  // Once more on a new connection when this one turns out to be gone, which a browser may only say as
  // it is used. Everything here can be done twice.
  async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await open();
    try {
      return await run(db);
    } catch (error) {
      const { name } = (error ?? {}) as { name?: string };
      if (name !== "InvalidStateError" && name !== "UnknownError") throw error;
      if (current === db) opened = null;
      db.close();
      return run(await open());
    }
  }

  const done = (tx: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });

  // Deletes the document's rows that exist now, then runs `then` in the same transaction.
  const deleteDoc = (store: IDBObjectStore, docId: string, then?: () => void) => {
    const keys = store.index("doc").getAllKeys(IDBKeyRange.only(docId));
    keys.onsuccess = () => {
      for (const key of keys.result) store.delete(key);
      then?.();
    };
  };

  return {
    load: (docId) =>
      withDatabase(async (db) => {
        const tx = db.transaction("updates", "readonly");
        const request = tx.objectStore("updates").index("doc").getAll(IDBKeyRange.only(docId));
        await done(tx);
        return (request.result as Array<{ data: Uint8Array }>).map((row) => row.data);
      }),
    append: (docId, update) =>
      withDatabase(async (db) => {
        const tx = db.transaction("updates", "readwrite");
        tx.objectStore("updates").add({ doc: docId, data: update });
        await done(tx);
      }),
    replace: (docId, state) =>
      withDatabase(async (db) => {
        const tx = db.transaction("updates", "readwrite");
        const store = tx.objectStore("updates");
        deleteDoc(store, docId, () => store.add({ doc: docId, data: state }));
        await done(tx);
      }),
    clear: (docId) =>
      withDatabase(async (db) => {
        const tx = db.transaction(["updates", "dirty"], "readwrite");
        deleteDoc(tx.objectStore("updates"), docId);
        tx.objectStore("dirty").delete(docId);
        await done(tx);
      }),
    setDirty: (docId, dirty) =>
      withDatabase(async (db) => {
        const tx = db.transaction("dirty", "readwrite");
        if (dirty) tx.objectStore("dirty").put(true, docId);
        else tx.objectStore("dirty").delete(docId);
        await done(tx);
      }),
    dirty: () =>
      withDatabase(async (db) => {
        const tx = db.transaction("dirty", "readonly");
        const request = tx.objectStore("dirty").getAllKeys();
        await done(tx);
        return (request.result as IDBValidKey[]).map(String);
      }),
    stored: () =>
      withDatabase(async (db) => {
        const tx = db.transaction(["updates", "dirty"], "readonly");
        const ids = new Set<string>();
        const cursor = tx.objectStore("updates").index("doc").openKeyCursor(null, "nextunique");
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          ids.add(String(cursor.result.key));
          cursor.result.continue();
        };
        const dirty = tx.objectStore("dirty").getAllKeys();
        await done(tx);
        for (const key of dirty.result) ids.add(String(key));
        return [...ids];
      }),
  };
}

// The documents with unacknowledged edits in the IndexedDB copy named `name`, without keeping it
// open; none when there is no copy.
export async function indexedDbYjsDirty(name: string): Promise<string[]> {
  const known = await indexedDB.databases?.();
  if (known && !known.some((db) => db.name === `${name}-yjs`)) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`${name}-yjs`);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains("dirty")) return [];
    const tx = db.transaction("dirty", "readonly");
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = tx.objectStore("dirty").getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return keys.map(String);
  } finally {
    db.close();
  }
}

// Removes the IndexedDB copy named `name`. Rejects while a window still has it open (the browser
// then removes it once that window lets go).
export function deleteIndexedDbYjsPersistence(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(`${name}-yjs`);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("The copy is open in another window"));
  });
}
