import { describe, expect, test } from "bun:test";

import type { FilterNode } from "../database/index.ts";
import { withSearch } from "./search.ts";

const A = "01928000-0000-0000-0000-000000000000";
const TITLE = "01968000-0000-0000-0000-000000000000";
const ID = "01JI0000000000000000000000";
const issueId = { id: ID, config: { prefix: "LYD" } };

describe("search in a view", () => {
  test("search joins the filter without exceeding its depth", () => {
    expect(withSearch(null, TITLE, "  ")).toBeNull();
    expect(withSearch(null, TITLE, "abc")).toEqual({
      type: "condition",
      propertyId: TITLE,
      op: "contains",
      value: "abc",
    });
    const condition: FilterNode = { type: "condition", propertyId: A, op: "contains", value: "x" };
    const joined = withSearch(
      { type: "group", combinator: "and", children: [condition] },
      TITLE,
      "abc",
    );
    expect(joined?.type === "group" && joined.children).toHaveLength(2);
    const wrapped = withSearch(
      { type: "group", combinator: "or", children: [condition] },
      TITLE,
      "abc",
    );
    expect(wrapped?.type === "group" && wrapped.combinator).toBe("and");
  });

  test("the view's search also finds a page by its id", () => {
    const title = { type: "condition", propertyId: TITLE, op: "contains" } as const;
    expect(withSearch(null, TITLE, "LYD-12", [issueId])).toEqual({
      type: "group",
      combinator: "or",
      children: [
        { ...title, value: "LYD-12" },
        { type: "condition", propertyId: ID, op: "eq", value: 12 },
      ],
    });
    expect(withSearch(null, TITLE, "lyd-12", [issueId])).toMatchObject({ combinator: "or" });
    expect(withSearch(null, TITLE, "12", [issueId])).toMatchObject({ combinator: "or" });
    // Not an id of this property: the title search alone.
    expect(withSearch(null, TITLE, "ABC-12", [issueId])).toEqual({ ...title, value: "ABC-12" });
    expect(withSearch(null, TITLE, "bug", [issueId])).toEqual({ ...title, value: "bug" });
    // Joins a root "and" filter as one more child.
    const and = {
      type: "group" as const,
      combinator: "and" as const,
      children: [{ type: "condition" as const, propertyId: ID, op: "eq" as const, value: 1 }],
    };
    const joined = withSearch(and, TITLE, "LYD-3", [issueId]);
    expect(joined?.type === "group" && joined.children.at(-1)).toMatchObject({ combinator: "or" });
  });
});
