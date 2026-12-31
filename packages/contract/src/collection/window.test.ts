import { describe, expect, test } from "bun:test";

import type { ViewRow } from "../database/index.ts";
import { createWindowCache } from "./window.ts";
import type { ViewItemsState, ViewParams } from "./window.ts";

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

const grouped = (groupBy: ViewParams["view"], viewId = "v"): ViewParams => ({
  databaseId: "a",
  viewId,
  view: groupBy,
});
const byTag = { config: { groupBy: { propertyId: "tag", direction: "asc" as const } } };

describe("createWindowCache", () => {
  for (const [change, next] of [
    ["the groups go", grouped({ config: { groupBy: null } })],
    ["other groups load", grouped({ config: { groupBy: { propertyId: "who" } } })],
    ["another view with the same groups loads", grouped(byTag, "w")],
  ] as const)
    test(`shows none of a grouped view's rows while ${change}`, () => {
      const snapshot = createWindowCache();
      snapshot(handle("1", loaded("r1", "r1")), grouped(byTag));
      const shown = snapshot(handle("2", loading), next);
      expect(shown.rows).toEqual([]);
      expect(shown.isLoading).toBe(true);
    });

  test("keeps a grouped view's rows while the same groups load folded or searched", () => {
    const snapshot = createWindowCache();
    const first = snapshot(handle("1", loaded("r1")), grouped(byTag));
    const folded = { config: { groupBy: { ...byTag.config.groupBy, collapsed: ["x"] } } };
    expect(snapshot(handle("2", loading), grouped(folded))).toBe(first);
    const filter = { type: "condition", propertyId: "t", op: "contains", value: "a" } as const;
    const searched = grouped({ config: { ...byTag.config, filter } });
    expect(snapshot(handle("3", loading), searched)).toBe(first);
  });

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
