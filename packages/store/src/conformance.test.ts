import { afterAll, beforeAll, expect, test } from "bun:test";

import { replay } from "@lydie/runtime/conformance";
import { readRecordings, readSeed } from "@lydie/runtime/conformance/files";

import { clear, sqliteHost, strayDerived } from "../test/conformance-host.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";
import type { TestStore } from "./test-utils.ts";

const stores = {} as Record<"local" | "hosted", TestStore>;
beforeAll(async () => {
  stores.local = await openTestStore("local");
  stores.hosted = await openTestStore("synced");
});
afterAll(closeTestStores);

// Where SQLite is known to differ from what is recorded (each recording's `about` says how). Once
// it no longer does, its name goes from here.
const DIFFERS = new Set([
  "found/stores-differ-over-a-quote-in-a-key",
  "found/stores-differ-over-an-empty-checkbox",
  "found/stores-differ-over-a-number-that-contains",
  "found/stores-differ-over-the-group-of-a-large-number",
]);

for (const [name, recording] of readRecordings()) {
  test(name, async () => {
    const { store } = stores[recording.mode];
    await clear(store.db);
    const seed = recording.seed ? readSeed(recording.seed) : null;
    const mismatch = await replay(recording, seed, await sqliteHost(store));
    if (DIFFERS.has(name)) expect(mismatch).not.toBeNull();
    else expect(mismatch).toBeNull();
    expect(await strayDerived(store.db)).toEqual([]);
  });
}
