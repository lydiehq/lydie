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

for (const [name, recording] of readRecordings()) {
  test(name, async () => {
    const { store } = stores[recording.mode];
    await clear(store.db);
    const seed = recording.seed ? readSeed(recording.seed) : null;
    expect(await replay(recording, seed, await sqliteHost(store))).toBeNull();
    expect(await strayDerived(store.db)).toEqual([]);
  });
}
