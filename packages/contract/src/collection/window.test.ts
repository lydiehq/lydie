import { describe, expect, test } from "bun:test";

import type { ViewRow } from "../database/index.ts";
import { createWindowCache } from "./window.ts";
import type { ViewItemsState } from "./window.ts";

const row = (id: string) => ({ id }) as unknown as ViewRow;

function handle(key: string, state: ViewItemsState) {
  return { key, getSnapshot: () => state };
}

const loaded = (...ids: string[]): ViewItemsState => ({
  data: [
    ...ids.map((id) => ({ kind: "row" as const, key: id, row: row(id) })),
    { kind: "meta", key: "meta", total: ids.length, offset: 0, viewType: "table" },
  ],
  isLoading: false,
  error: undefined,
});
const loading: ViewItemsState = { data: [], isLoading: true, error: undefined };

describe("createWindowCache", () => {
  test("keeps the last result while another window of the same database loads", () => {
    const snapshot = createWindowCache();
    const first = snapshot(handle("a:1", loaded("r1")), { databaseId: "a" });
    const next = snapshot(handle("a:2", loading), { databaseId: "a", window: { offset: 100 } });
    expect(next).toBe(first);
    expect(next.answers).toEqual({ databaseId: "a" });
  });

  test("shows nothing of another database while it loads", () => {
    const snapshot = createWindowCache();
    snapshot(handle("a:1", loaded("r1")), { databaseId: "a" });
    const next = snapshot(handle("b:1", loading), { databaseId: "b" });
    expect(next.rows).toEqual([]);
    expect(next.isLoading).toBe(true);
  });
});
