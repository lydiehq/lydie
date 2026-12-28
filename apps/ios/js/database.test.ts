import { expect, mock, spyOn, test } from "bun:test";

import type { Host, SqlAnswer } from "./host.ts";

// SQLite as Swift answers for it: `run` gives the rows of a statement or throws.
let run: (sql: string) => Record<string, unknown>[] = () => [];
let open: () => void = () => {};
let isThere = true;
const scope = globalThis as unknown as { __host: Partial<Host> };
const answer = (call: number, value: () => unknown) =>
  void Promise.resolve().then(async () => {
    const { answers } = await import("./host.ts");
    try {
      answers.settle(call, null, value());
    } catch (error) {
      answers.settle(call, (error as Error).message, null);
    }
  });
let connections = 0;
const closed: number[] = [];
scope.__host = {
  sqlOpen: (call) =>
    answer(call, () => {
      open();
      return ++connections;
    }),
  sqlRun: (call, _connection, sql) =>
    answer(call, (): SqlAnswer => ({ rows: run(sql), changes: 0, lastId: 0 })),
  sqlClose: (call, connection) => answer(call, () => void closed.push(connection)),
  native: (call, name) => {
    if (name !== "file.exists") throw new Error(name);
    answer(call, () => String(isThere));
  },
};
const { HostAdapter, readSchemaVersion } = await import("./database.ts");

const HOOKS = "SELECT powersync_update_hooks('get') AS tables";
const fail = (message: string) => {
  throw new Error(message);
};
const databaseOver = (hooks: () => string) => {
  open = () => {};
  run = (sql) => (sql === HOOKS ? [{ tables: hooks() }] : []);
  return new HostAdapter("test.sqlite");
};

test("a listener that throws fails no write, holds up none after it, and the others still hear", async () => {
  const error = spyOn(console, "error").mockImplementation(() => {});
  const db = databaseOver(() => '["documents"]');
  const hear = mock();
  db.registerListener({ tablesUpdated: () => fail("a screen that is gone") });
  db.registerListener({ tablesUpdated: hear });
  expect(await db.writeLock(async () => "one")).toBe("one");
  expect(await db.writeLock(async () => "two")).toBe("two");
  expect(hear).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(2);
  error.mockRestore();
});

test("a query for the changed tables that fails is an error, and the next write goes on", async () => {
  let isBroken = true;
  const db = databaseOver(() => (isBroken ? fail("disk I/O error") : "[]"));
  await expect(db.writeLock(async () => {})).rejects.toThrow("disk I/O error");
  isBroken = false;
  expect(await db.writeLock(async () => "after")).toBe("after");
  await db.close();
});

test("only a missing file or table is a database from before versions", async () => {
  open = () => {};
  run = (sql) => (sql.startsWith("SELECT") ? [{ value: "7" }] : []);
  expect(await readSchemaVersion("a")).toBe(7);

  run = (sql) => (sql.startsWith("SELECT") ? fail(`no such table: lydie_meta (${sql})`) : []);
  expect(await readSchemaVersion("a")).toBe(0);

  open = () => fail("unable to open database file (open)");
  isThere = false;
  expect(await readSchemaVersion("a")).toBe(0);
  isThere = true;
  await expect(readSchemaVersion("a")).rejects.toThrow("unable to open");

  open = () => {};
  run = (sql) => (sql.startsWith("SELECT") ? fail("database is locked (SELECT)") : []);
  closed.length = 0;
  await expect(readSchemaVersion("a")).rejects.toThrow("locked");
  expect(closed).toHaveLength(1);
});

test("a database whose version cannot be read is not opened", async () => {
  const { openStore } = await import("./store.ts");
  const opened: number[] = [];
  open = () => void opened.push(1);
  run = (sql) => (sql.startsWith("SELECT") ? fail("database disk image is malformed") : []);
  await expect(openStore("a", "local")).rejects.toThrow("malformed");
  // Only to read the version.
  expect(opened).toHaveLength(1);
});
