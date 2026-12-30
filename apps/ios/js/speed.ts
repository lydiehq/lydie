// The core's own measures (packages/host/test/speed) in this app. A script of its own: their types need Bun's.
import { createResults } from "../../../packages/host/test/speed/measure.ts";
import type { Seeded } from "../../../packages/host/test/speed/seeded.ts";
import { walk } from "../../../packages/host/test/speed/walk.ts";
import { addCalls } from "./calls.ts";
import { folders, native } from "./phone/native.ts";
import { openStore } from "./store.ts";

addCalls({
  // What a person does, timed on this device (packages/host/AGENTS.md, "On a phone").
  async speed(options: { path: string; seeded: Seeded; only: string; samples: number }) {
    const results = createResults();
    let copies = 0;
    await walk({
      device: {
        clock: {
          // What a person waits: SQL has threads of its own here.
          start() {
            const since = performance.now();
            return () => performance.now() - since;
          },
          turn: () => new Promise((resolve) => setTimeout(resolve, 0)),
          pace: () => 1,
          tidy() {},
          letterMs: 150,
        },
        async open(heard) {
          const to = `${folders.temporary}/speed-${++copies}.sqlite`;
          await native("file.copy", { path: options.path, to });
          return openStore(to, "synced", {
            // Made ids are of January: nothing here is old.
            historyRetention: { days: 100_000 },
            activityRetentionDays: 100_000,
            maintenanceDelayMs: 2 ** 31 - 1,
            heard,
          });
        },
      },
      seeded: options.seeded,
      results,
      seen: new Map(),
      samples: options.samples,
      only: options.only,
      show: undefined,
    });
    return results.summary();
  },
});
