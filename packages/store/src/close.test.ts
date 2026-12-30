import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CommonPowerSyncDatabase } from "@powersync/common";

import { createChanges } from "./changes.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

test("closing twice closes the database once", async () => {
  const { store } = await openTestStore();
  const close = spyOn(store.db, "close");
  await Promise.all([store.close(), store.close()]);
  expect(close).toHaveBeenCalledTimes(1);
});

test("guard reads waiting at close, and any after, are refused instead of left hanging", async () => {
  let watches = 0;
  const db = {
    onChange: () => {
      watches++;
      return () => {};
    },
    get: () => new Promise(() => {}),
  } as unknown as CommonPowerSyncDatabase;
  const changes = createChanges(db, []);
  const waiting = changes.read({ sql: "SELECT 1", parameters: [], tables: [] });
  changes.close();
  let first: unknown = null;
  await waiting.catch((error: unknown) => (first = error));
  expect(first).toBeInstanceOf(Error);
  let second: unknown = null;
  await changes
    .read({ sql: "SELECT 1", parameters: [], tables: [] })
    .catch((e: unknown) => (second = e));
  expect(second).toBeInstanceOf(Error);
  changes.watch(["documents"], () => {});
  expect(watches).toBe(0);
});

// Its connection and PowerSync's timer would keep a process alive for good.
test("a database that cannot be opened is let go of", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-store-"));
  const path = join(dir, "broken.sqlite");
  writeFileSync(path, "no database".repeat(1000));
  const program = `const { openNodeStore } = await import(${JSON.stringify(join(import.meta.dir, "node.ts"))});
    await openNodeStore({ path: ${JSON.stringify(path)} }).catch((error) => console.log(String(error)));`;
  const app = Bun.spawn([process.execPath, "-e", program], { stdout: "pipe", timeout: 10_000 });
  await app.exited;
  rmSync(dir, { recursive: true, force: true });
  expect(await new Response(app.stdout).text()).toContain("not a database");
  expect(app.signalCode).toBeNull();
}, 15_000);
