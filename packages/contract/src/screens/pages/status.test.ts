import { expect, test } from "bun:test";

import { homeNotice } from "./status.ts";
import type { SyncState } from "./status.ts";

test("Home speaks of sync only when something is up", () => {
  const status = (state: SyncState["state"], rejected = 0) =>
    homeNotice({ state, rejected, pendingOperations: 2 } as SyncState);
  expect(["synced", "syncing", "connecting"].map((s) => status(s as "synced"))).toEqual([
    null,
    null,
    null,
  ]);
  expect(status("offline")).toBe("Offline, 2 changes waiting");
  expect(status("auth-expired")).toBe("Sign in again to sync");
  expect(status("synced", 1)).toBe("1 change could not be saved");
});
