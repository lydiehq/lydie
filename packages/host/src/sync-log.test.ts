import { expect, test } from "bun:test";

import { createObservable } from "@lydie/sync";
import type { SyncStatus } from "@lydie/sync";

import { createSyncLog } from "./sync-log.ts";

const well = { state: "synced", reason: null, error: null, pendingOperations: 0 } as SyncStatus;

test("what went wrong is kept with its time, kind and code, and nothing a page says", async () => {
  let kept: string | null = null;
  const options = {
    read: async () => kept,
    write: async (json: string) => void (kept = json),
    now: () => new Date(2026, 11, 28, 21, 58, 3),
  };
  const status = createObservable(well);
  const rejected = createObservable<
    { operationId: string; operation: string; reason: { code: string; message: string } }[]
  >([]);
  const log = createSyncLog(options);
  const off = log.follow({ status, rejected });

  const failing = {
    ...well,
    state: "error",
    reason: "download",
    error: "HTTP 401: [PSYNC_S2103] JWT has expired for “My diary”",
    pendingOperations: 2,
  } as SyncStatus;
  status.set(failing);
  // The same again, with another count.
  status.set({ ...failing, pendingOperations: 3 });
  status.set(well);
  rejected.set([
    {
      operationId: "o1",
      operation: "doc.rename",
      reason: { code: "forbidden", message: "Not “My diary”" },
    },
  ]);
  expect(log.lines.get()).toEqual([
    "2026-12-28 21:58:03  refused  doc.rename  forbidden",
    "2026-12-28 21:58:03  download  401 PSYNC_S2103  2 waiting",
  ]);
  off();
  await new Promise((resolve) => setTimeout(resolve, 5));

  // At the next start, and no more than twenty.
  const next = createSyncLog(options);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(next.lines.get()).toHaveLength(2);
  next.follow({ status, rejected });
  for (let i = 0; i < 30; i++) status.set(i % 2 ? well : { ...failing, error: `HTTP 5${i + 10}` });
  expect(next.lines.get()).toHaveLength(17);
  for (let i = 0; i < 30; i++) status.set(i % 2 ? well : { ...failing, error: `HTTP 4${i + 10}` });
  expect(next.lines.get()).toHaveLength(20);
});
