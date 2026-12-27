import { afterEach, expect, spyOn, test } from "bun:test";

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
