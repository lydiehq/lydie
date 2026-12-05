// What the local backend's live queries re-run on.
import { expect, test } from "bun:test";

import type { LydieEvent } from "@lydie/contract";

import { touchesTrash } from "./local.ts";

const WS = "ws";

const event = (type: string, data: Record<string, unknown>, workspaceId = WS) =>
  ({
    id: "e",
    type,
    workspaceId,
    at: "2026-11-16T00:00:00.000Z",
    actor: { type: "user", id: "u1" },
    operationId: "o",
    data,
  }) as unknown as LydieEvent;

test("the trash re-runs for what goes in or out of it, or changes in it", () => {
  const shown = [{ id: "in-trash" }];
  expect(touchesTrash(event("doc.deleted", { id: "a", deletedIds: ["a"] }), WS, shown)).toBe(true);
  expect(touchesTrash(event("attachment.purged", { id: "f" }), WS, shown)).toBe(true);
  expect(touchesTrash(event("doc.renamed", { id: "in-trash" }), WS, shown)).toBe(true);
  // Saving or renaming a live page, or anything in another workspace, does not.
  expect(touchesTrash(event("doc.bodyUpdated", { id: "a" }), WS, shown)).toBe(false);
  expect(touchesTrash(event("doc.renamed", { id: "a" }), WS, shown)).toBe(false);
  expect(touchesTrash(event("doc.deleted", { id: "a" }, "other"), WS, shown)).toBe(false);
});
