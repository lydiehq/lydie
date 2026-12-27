import { afterEach, expect, test } from "bun:test";

import { createIndexedDbYjsPersistence } from "./persistence.ts";

// As much of IndexedDB as storing a page's updates takes. Bun has none.
function fakeIndexedDb() {
  const rows: { doc: string; data: Uint8Array }[] = [];
  const connections: { closed: boolean; onclose: (() => void) | null; fails: string | null }[] = [];
  const later = <T extends object>(request: T, name: string) => {
    queueMicrotask(() => (request as Record<string, (() => void) | null>)[name]?.());
    return request;
  };
  const indexedDB = {
    open() {
      const connection = { closed: false, onclose: null, fails: null as string | null };
      connections.push(connection);
      const db = Object.assign(connection, {
        close: () => void (connection.closed = true),
        transaction() {
          if (connection.closed) throw new DOMException("closing", "InvalidStateError");
          const added: typeof rows = [];
          const tx = {
            error: null as DOMException | null,
            objectStore: () => ({
              add: (row: (typeof rows)[number]) => void added.push(row),
              index: () => ({
                getAll: (id: string) => ({ result: rows.filter(({ doc }) => doc === id) }),
              }),
            }),
          };
          if (connection.fails) {
            tx.error = new DOMException("Connection lost", connection.fails);
            return later(tx, "onabort");
          }
          queueMicrotask(() => rows.push(...added));
          return later(tx, "oncomplete");
        },
      });
      return later({ result: db }, "onsuccess");
    },
  };
  return { indexedDB, connections };
}

const before = { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange };
afterEach(() => void Object.assign(globalThis, before));

function setup() {
  const fake = fakeIndexedDb();
  Object.assign(globalThis, {
    indexedDB: fake.indexedDB,
    IDBKeyRange: { only: (key: string) => key },
  });
  return { ...fake, persistence: createIndexedDbYjsPersistence("test") };
}

test.each([
  [
    "says so",
    (c: { closed: boolean; onclose: (() => void) | null }) => {
      c.closed = true;
      c.onclose?.();
    },
  ],
  ["says so only when it is used", (c: { closed: boolean }) => void (c.closed = true)],
  ["fails what is under way", (c: { fails: string | null }) => void (c.fails = "UnknownError")],
])("what is typed is stored after the browser drops the connection and %s", async (_, drop) => {
  const { persistence, connections } = setup();
  await persistence.append("page", new Uint8Array([1]));
  drop(connections[0]! as never);
  await persistence.append("page", new Uint8Array([2]));
  expect(await persistence.load("page")).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
  expect(connections).toHaveLength(2);
});

test("a write refused for another reason fails once and keeps the connection", async () => {
  const { persistence, connections } = setup();
  await persistence.load("page");
  connections[0]!.fails = "QuotaExceededError";
  const failure = await persistence.append("page", new Uint8Array([1])).catch((e: Error) => e.name);
  expect(failure).toBe("QuotaExceededError");
  expect(connections).toHaveLength(1);
});
