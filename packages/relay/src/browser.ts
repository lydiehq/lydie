import { joinParts } from "./parts.ts";
import type { PageLevel } from "./protocol.ts";
import { further, RESEND } from "./storage.ts";
import type {
  Kept,
  Stored,
  StoredItem,
  StoredRecord,
  StoredUpdate,
  SyncStorage,
} from "./storage.ts";

const TABLES = [
  "updates",
  "sent",
  "heads",
  "current",
  "items",
  "records",
  "levels",
  "kept",
] as const;

// Where a connection was, and in which history.
type At = Pick<Stored, "history" | "seen" | "partly">;
type RecordRow = StoredRecord & { history: string };
const HISTORY = "history";

// A page that is closing loses a transaction that still waits for an answer, so a save only writes
// and commits at once: `sent` lists ids instead of changing their rows, each connection has its own
// `heads`, and records are kept by history. `load` puts them together. A save that forgets a page, or
// goes on in another history, has to look first, and is lost whole when the page closes meanwhile.
export function indexedDbStorage(name: string): SyncStorage {
  const connection = crypto.randomUUID();
  let opening: Promise<IDBDatabase> | null = null;
  let current: IDBDatabase | null = null;

  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${name}-relay`, 5);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Earlier versions were never in a build for people.
        for (const table of [...db.objectStoreNames]) db.deleteObjectStore(table);
        db.createObjectStore("updates", { keyPath: "id" }).createIndex("doc", "doc");
        db.createObjectStore("sent");
        db.createObjectStore("heads");
        // The history that counts.
        db.createObjectStore("current");
        db.createObjectStore("items", { keyPath: "id" });
        const records = db.createObjectStore("records", {
          keyPath: ["history", "doc", "record.seq"],
        });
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
      const {
        done,
        updates,
        sent,
        heads,
        current: now,
        records,
        ...others
      } = begin(current ?? (await open()));
      const positions = heads.getAll();
      const history = now.get(HISTORY);
      const taken = sent.getAllKeys();
      const items = others.items.getAll();
      const said = records.getAll();
      const levels = others.levels.getAll();
      const kept = others.kept.getAll();
      const rows = updates.getAll();
      const result: Stored = {
        history: "",
        seen: 0,
        partly: null,
        updates: [],
        items: [],
        records: [],
        levels: [],
        kept: [],
      };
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
        result.levels = levels.result as PageLevel[];
        result.kept = kept.result as Kept[];
        result.history = (history.result as string | undefined) ?? "";
        for (const row of said.result as RecordRow[]) {
          const { doc, record } = row;
          if (row.history === result.history) result.records.push({ doc, record });
          else records.delete([row.history, doc, record.seq]);
        }
        for (const at of positions.result as At[]) {
          if (at.history === result.history) {
            const { seen, partly } = further(at, result);
            Object.assign(result, { seen, partly });
          } else if (!result.kept.some(({ key }) => key === RESEND)) {
            const resend = { key: RESEND, value: "1" };
            result.kept.push(resend);
            others.kept.put(resend);
          }
        }
        heads.clear();
        const { history: its, seen, partly } = result;
        heads.put({ history: its, seen, partly } satisfies At, connection);
      };
      await done;
      return result;
    },
    async save(change) {
      const begun = begin(current ?? (await open()));
      const { tx, done, updates, sent, heads, current: now, items, records, levels, kept } = begun;
      const { history, seen, partly } = change;
      const write = () => {
        for (const id of change.drop) {
          updates.delete(id);
          items.delete(id);
        }
        for (const row of change.add) updates.put(row);
        for (const id of change.sent) sent.put(true, id);
        for (const item of change.items) items.put(item);
        for (const row of change.records) records.put({ ...row, history } satisfies RecordRow);
        for (const row of change.levels) levels.put(row);
        for (const row of change.kept) {
          if (row.value === null) kept.delete(row.key);
          else kept.put(row);
        }
        heads.put({ history, seen, partly } satisfies At, connection);
        tx.commit();
      };
      if (!change.gone.length && !change.restarts) {
        write();
        return done;
      }
      const positions = heads.getAll();
      const taken = sent.getAllKeys();
      const found = change.gone.map((doc) => ({
        updates: updates.index("doc").getAll(doc),
        records: records.index("doc").getAllKeys(doc),
      }));
      const last = now.get(HISTORY);
      last.onsuccess = () => {
        const isAnother = last.result !== history;
        if (change.restarts && isAnother) {
          now.put(history, HISTORY);
          records.clear();
        }
        const isCurrent =
          (change.restarts || !isAnother) &&
          (positions.result as At[]).every((at) => at.history !== history || at.seen <= seen);
        const isSent = new Set([...taken.result, ...change.sent]);
        for (const { updates: rows, records: keys } of isCurrent ? found : []) {
          for (const row of rows.result as StoredUpdate[]) {
            if (!row.unsent || isSent.has(row.id)) updates.delete(row.id);
          }
          for (const key of keys.result) records.delete(key);
        }
        write();
      };
      return done;
    },
  };
}
