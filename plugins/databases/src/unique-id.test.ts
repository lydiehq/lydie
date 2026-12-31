import { describe, expect, test } from "bun:test";

import type { DatabaseProperty, FilterNode } from "@lydie/plugin-api/databases";
import { impliedValues, valueLabel } from "@lydie/plugin-api/databases";

const T = "2026-11-13T00:00:00.000Z";
const ID = "01JI0000000000000000000000";
const issueId: DatabaseProperty = {
  id: ID,
  workspaceId: "ws",
  databaseId: "db",
  name: "ID",
  type: "uniqueId",
  key: "ID",
  config: { prefix: "LYD" },
  sortKey: "a",
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
};

describe("uniqueId in views", () => {
  test("filter values read as the ids show", () => {
    expect(valueLabel(12, issueId)).toBe("LYD-12");
    expect(valueLabel([1, 2], issueId)).toBe("LYD-1, LYD-2");
    expect(valueLabel(12, { ...issueId, config: {} })).toBe("12");
  });

  test("a new page never gets an id from the filter", () => {
    const filter: FilterNode = { type: "condition", propertyId: ID, op: "eq", value: 4 };
    expect(impliedValues(filter, [issueId], { me: null, now: 0, today: "1970-01-01" })).toEqual({});
  });
});
