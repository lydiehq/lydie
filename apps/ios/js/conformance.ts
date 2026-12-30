// The core's own recordings (packages/runtime/conformance) over the host's SQLite: what every operation does.
import { replay } from "@lydie/runtime/conformance";
import type { Recording, Seed } from "@lydie/runtime/conformance";
import { createSchema, createStore } from "@lydie/store";
import type { Store } from "@lydie/store";

import { clear, sqliteHost, strayDerived } from "../../../packages/store/test/conformance-host.ts";
import { addCalls } from "./calls.ts";
import { HostDatabase } from "./database.ts";
import { folders } from "./phone/native.ts";

const stores = new Map<string, Promise<Store>>();
const storeOf = (mode: Recording["mode"]) => {
  let store = stores.get(mode);
  if (!store) {
    const path = `${folders.temporary}/conformance-${mode}-${Date.now()}.sqlite`;
    // The recordings' ids look too old to keep: the store would prune their history while they play.
    store = createStore(
      new HostDatabase(path, createSchema(mode === "local" ? "local" : "synced")),
      {
        maintenanceDelayMs: 3_600_000,
      },
    );
    stores.set(mode, store);
  }
  return store;
};

addCalls({
  // Null, or the step and what was first otherwise.
  async conform({ recording, seed }: { recording: Recording; seed: Seed | null }) {
    const store = await storeOf(recording.mode);
    await clear(store.db);
    const mismatch = await replay(recording, seed, await sqliteHost(store));
    if (mismatch) return mismatch;
    const stray = await strayDerived(store.db);
    return stray.length ? stray : null;
  },
});
