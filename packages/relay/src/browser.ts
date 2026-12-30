import * as Y from "yjs";

import type { StoredUpdate, SyncStorage } from "./storage.ts";

const TABLES = ["updates", "sent", "seen"];

// A page that is closing loses a transaction that still waits for an answer, so a save only writes
// and commits at once: `sent` lists ids instead of changing their rows, and each connection has its
// own `seen`. `load` puts them together.
export function indexedDbStorage(name: string): SyncStorage {
  const connection = crypto.randomUUID();
  let opening: Promise<IDBDatabase> | null = null;
  let current: IDBDatabase | null = null;

  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${name}-relay`, 1);
      request.onupgradeneeded = () => {
        const updates = request.result.createObjectStore("updates", { keyPath: "id" });
        updates.createIndex("doc", "doc");
        request.result.createObjectStore("sent");
        request.result.createObjectStore("seen");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => forget(db);
        current = db;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    }));

  function forget(db: IDBDatabase) {
    if (current !== db) return;
    current = null;
    opening = null;
  }

  // The browser may drop a connection and say so only when it is used: the next call opens another.
  function begin(db: IDBDatabase) {
    try {
      const tx = db.transaction(TABLES, "readwrite");
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      done.catch((error: unknown) => {
        const { name: kind } = (error ?? {}) as { name?: string };
        if (kind === "UnknownError" || kind === "InvalidStateError") forget(db);
      });
      const [updates, sent, seen] = TABLES.map((table) => tx.objectStore(table));
      return { tx, done, updates: updates!, sent: sent!, seen: seen! };
    } catch (error) {
      forget(db);
      throw error;
    }
  }

  return {
    async load() {
      const { done, updates, sent, seen } = begin(current ?? (await open()));
      const heads = seen.getAll();
      const taken = sent.getAllKeys();
      const rows = updates.getAll();
      const result = { seen: 0, updates: [] as StoredUpdate[] };
      rows.onsuccess = () => {
        const isSent = new Set(taken.result);
        const byDoc = new Map<string, StoredUpdate[]>();
        for (const row of rows.result as StoredUpdate[]) {
          const unsent = row.unsent && !isSent.has(row.id);
          if (unsent !== row.unsent) updates.put({ ...row, unsent });
          const list = byDoc.get(row.doc);
          if (list) list.push({ ...row, unsent });
          else byDoc.set(row.doc, [{ ...row, unsent }]);
        }
        sent.clear();
        // An unsent update stays by itself: its id is how the client that made it says it was sent.
        for (const [doc, list] of byDoc) {
          const known = list.filter(({ unsent }) => !unsent);
          if (known.length < 2) {
            result.updates.push(...list);
            continue;
          }
          const whole = {
            id: crypto.randomUUID(),
            doc,
            update: Y.mergeUpdates(known.map(({ update }) => update)),
            unsent: false,
          };
          for (const { id } of known) updates.delete(id);
          updates.put(whole);
          result.updates.push(whole, ...list.filter(({ unsent }) => unsent));
        }
        result.seen = Math.max(0, ...(heads.result as number[]));
        seen.clear();
        seen.put(result.seen, connection);
      };
      await done;
      return result;
    },
    async save(change) {
      const { tx, done, updates, sent, seen } = begin(current ?? (await open()));
      const write = () => {
        for (const row of change.add) updates.put(row);
        for (const id of change.sent) sent.put(true, id);
        seen.put(change.seen, connection);
        tx.commit();
      };
      if (!change.gone.length) {
        write();
        return done;
      }
      const heads = seen.getAll();
      const keys = change.gone.map((doc) => updates.index("doc").getAllKeys(doc));
      keys.at(-1)!.onsuccess = () => {
        const isCurrent = (heads.result as number[]).every((head) => head <= change.seen);
        if (isCurrent) for (const { result } of keys) for (const key of result) updates.delete(key);
        write();
      };
      return done;
    },
  };
}
