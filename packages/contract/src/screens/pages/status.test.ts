import { expect, test } from "bun:test";

import { homeNotice, syncLine } from "./status.ts";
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

test("an error says what to do where a person can do something", () => {
  const line = (reason: SyncState["reason"], outdated = false) =>
    syncLine({ state: "error", rejected: 0, outdated, reason } as SyncState);
  expect(line("outdated", true)).toBe("Update Lydie to sync");
  expect(line("storage-full")).toBe("Free up space to sync");
  expect(line("stalled")).toBe("Close other Lydie tabs to sync");
  for (const reason of ["upload", "download", "checkpoint", undefined] as const)
    expect(line(reason)).toBe("Could not sync");
});
