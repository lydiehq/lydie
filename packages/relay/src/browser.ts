import { joinParts } from "./parts.ts";
import type { PageLevel } from "./protocol.ts";
import type {
  Kept,
  Stored,
  StoredItem,
  StoredRecord,
  StoredUpdate,
  SyncStorage,
} from "./storage.ts";

const TABLES = ["updates", "sent", "seen", "items", "records", "levels", "kept"] as const;

// A page that is closing loses a transaction that still waits for an answer, so a save only writes
// and commits at once: `sent` lists ids instead of changing their rows, and each connection has its
// own `seen`. `load` puts them together.
export function indexedDbStorage(name: string): SyncStorage {
  const connection = crypto.randomUUID();
  let opening: Promise<IDBDatabase> | null = null;
  let current: IDBDatabase | null = null;

  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${name}-relay`, 4);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Earlier versions were never in a build for people.
        for (const table of [...db.objectStoreNames]) db.deleteObjectStore(table);
        db.createObjectStore("updates", { keyPath: "id" }).createIndex("doc", "doc");
        db.createObjectStore("sent");
        db.createObjectStore("seen");
        db.createObjectStore("items", { keyPath: "id" });
        const records = db.createObjectStore("records", { keyPath: ["doc", "record.seq"] });
        records.createIndex("doc", "doc");
        db.createObjectStore("levels", { keyPath: "page" });
        db.createObjectStore("kept", { keyPath: "key" });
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
      const tables = Object.fromEntries(TABLES.map((table) => [table, tx.objectStore(table)]));
      return { tx, done, ...(tables as Record<(typeof TABLES)[number], IDBObjectStore>) };
    } catch (error) {
      forget(db);
      throw error;
    }
  }

  return {
    async load() {
      const { done, updates, sent, seen, ...others } = begin(current ?? (await open()));
      const heads = seen.getAll();
      const taken = sent.getAllKeys();
      const items = others.items.getAll();
      const records = others.records.getAll();
      const levels = others.levels.getAll();
      const kept = others.kept.getAll();
      const rows = updates.getAll();
      const result: Stored = { seen: 0, updates: [], items: [], records: [], levels: [], kept: [] };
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
          const update = known.length > 1 ? joinParts(known.map((row) => row.update)) : null;
          if (!update) {
            for (const row of list) result.updates.push(row);
            continue;
          }
          const whole = { id: crypto.randomUUID(), doc, update, unsent: false };
          for (const { id } of known) updates.delete(id);
          updates.put(whole);
          result.updates.push(whole, ...list.filter(({ unsent }) => unsent));
        }
        result.items = items.result as StoredItem[];
        result.records = records.result as StoredRecord[];
        result.levels = levels.result as PageLevel[];
        result.kept = kept.result as Kept[];
        result.seen = Math.max(0, ...(heads.result as number[]));
        seen.clear();
        seen.put(result.seen, connection);
      };
      await done;
      return result;
    },
    async save(change) {
      const begun = begin(current ?? (await open()));
      const { tx, done, updates, sent, seen, items, records, levels, kept } = begun;
      const write = () => {
        for (const id of change.drop) {
          updates.delete(id);
          items.delete(id);
        }
        for (const row of change.add) updates.put(row);
        for (const id of change.sent) sent.put(true, id);
        for (const item of change.items) items.put(item);
        for (const row of change.records) records.put(row);
        for (const row of change.levels) levels.put(row);
        for (const row of change.kept) {
          if (row.value === null) kept.delete(row.key);
          else kept.put(row);
        }
        seen.put(change.seen, connection);
        tx.commit();
      };
      if (!change.gone.length) {
        write();
        return done;
      }
      const heads = seen.getAll();
      const found = change.gone.flatMap((doc) =>
        [updates, records].map((table) => ({ table, keys: table.index("doc").getAllKeys(doc) })),
      );
      found.at(-1)!.keys.onsuccess = () => {
        const isCurrent = (heads.result as number[]).every((head) => head <= change.seen);
        if (isCurrent) {
          for (const { table, keys } of found) for (const key of keys.result) table.delete(key);
        }
        write();
      };
      return done;
    },
  };
}
