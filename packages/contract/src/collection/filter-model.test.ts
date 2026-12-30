import { describe, expect, test } from "bun:test";

import type { FilterNode, FilterValue } from "../database/index.ts";
import {
  addCondition,
  addGroup,
  canAddGroup,
  countConditions,
  defaultCondition,
  defaultValue,
  fromRoot,
  needsValue,
  nodeAt,
  removeAt,
  setCombinator,
  toRoot,
  updateCondition,
} from "./filter-model.ts";

const A = "01928000-0000-0000-0000-000000000000";
const B = "0192c000-0000-0000-0000-000000000000";
const TITLE = "01968000-0000-0000-0000-000000000000";

describe("filter model", () => {
  test("an empty filter is an empty and-group, saved as null", () => {
    const root = toRoot(null);
    expect(root).toEqual({ type: "group", combinator: "and", children: [] });
    expect(fromRoot(root)).toBeNull();
  });

  test("a single condition is wrapped; a not-group too", () => {
    const condition = { type: "condition" as const, propertyId: A, op: "eq" as const, value: "x" };
    expect(toRoot(condition).children).toEqual([condition]);
    const not = { type: "group" as const, combinator: "not" as const, children: [condition] };
    expect(toRoot(not).children).toEqual([not]);
  });

  test("add, nest, update, combine and remove by path", () => {
    let root = toRoot(null);
    root = addCondition(root, [], defaultCondition({ id: A, type: "text" }));
    root = addGroup(root, [], defaultCondition({ id: B, type: "number" }));
    expect(root.children).toHaveLength(2);
    const group = nodeAt(root, [1]);
    expect(group?.type === "group" && group.combinator).toBe("or");
    root = addCondition(root, [1], defaultCondition({ id: A, type: "text" }));
    root = updateCondition(root, [1, 0], { op: "gt", value: 3 });
    expect(nodeAt(root, [1, 0])).toEqual({ type: "condition", propertyId: B, op: "gt", value: 3 });
    root = setCombinator(root, [], "or");
    expect(root.combinator).toBe("or");
    expect(countConditions(root)).toBe(3);
    // Removing the nested group's last two conditions removes the group.
    root = removeAt(root, [1, 1]);
    root = removeAt(root, [1, 0]);
    expect(root.children).toHaveLength(1);
    expect(nodeAt(root, [1])).toBeNull();
  });

  test("operators without values drop the value", () => {
    let root = addCondition(toRoot(null), [], defaultCondition({ id: A, type: "text" }));
    root = updateCondition(root, [0], { op: "isEmpty" });
    expect(nodeAt(root, [0])).toEqual({ type: "condition", propertyId: A, op: "isEmpty" });
    expect(needsValue("isEmpty")).toBe(false);
    expect(needsValue("eq")).toBe(true);
  });

  test("a range starts without ends, except between dates", () => {
    for (const type of ["number", "uniqueId", "formula", "rollup"] as const)
      expect(defaultValue(type, "between")).toEqual([]);
    expect(defaultValue("date", "between")).toEqual([
      { relative: "today" },
      { relative: "today", amount: 7, unit: "day" },
    ]);
  });

  test("the complete part of a filter leaves out conditions without their values", () => {
    const is = (op: "eq" | "in" | "between" | "isEmpty", value?: FilterValue) =>
      ({ type: "condition", propertyId: A, op, value }) as const;
    const kept = [is("eq", 0), is("eq", false), is("between", [1, 2]), is("isEmpty")];
    const unfinished = [is("eq", ""), is("eq", null), is("in", []), is("between", ["", 2])];
    const or = { type: "group" as const, combinator: "or" as const };
    const root = (...children: FilterNode[]) => ({ ...toRoot(null), children });
    expect(
      fromRoot(root(...kept, ...unfinished, { ...or, children: unfinished }), { complete: true }),
    ).toEqual(root(...kept));
    expect(fromRoot(root(...unfinished), { complete: true })).toBeNull();
  });

  test("nesting stops at the schema's depth", () => {
    expect(canAddGroup([])).toBe(true);
    expect(canAddGroup([0])).toBe(true);
    expect(canAddGroup([0, 0])).toBe(false);
    let root = addGroup(toRoot(null), [], defaultCondition({ id: A, type: "text" }));
    root = addGroup(root, [0], defaultCondition({ id: A, type: "text" }));
    const deep = addGroup(root, [0, 1], defaultCondition({ id: A, type: "text" }));
    expect(deep).toBe(root);
  });
});
