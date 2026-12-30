import { expect, test } from "bun:test";

import { ViewConfig } from "../../database/index.ts";
import type { DatabaseProperty, FilterCondition, FilterNode } from "../../database/index.ts";
import {
  conditionOf,
  conditionText,
  filterEntries,
  narrowing,
  takesEntry,
  withEntry,
} from "./filter.ts";

const property = (name: string, type: DatabaseProperty["type"], config = {}) =>
  ({ id: name, name, key: name, type, config }) as DatabaseProperty;
const status = property("Status", "status");
const tags = property("Tags", "multiSelect");
const title = property("Name", "title");
const due = property("Due", "date");
const owner = property("Owner", "person");
const id = property("ID", "uniqueId", { prefix: "LYD" });

const condition = (value: string): FilterCondition => ({
  type: "condition",
  propertyId: "Status",
  op: "eq",
  value,
});
const [a, b, c] = [condition("a"), condition("b"), condition("c")];
const group = (combinator: "and" | "or" | "not", ...children: FilterNode[]): FilterNode => ({
  type: "group",
  combinator,
  children,
});

test("several values are any of them, and none is no condition", () => {
  expect(conditionOf(status, "eq", [])).toBeNull();
  expect(conditionOf(status, "eq", ["Todo"])).toMatchObject({ op: "eq", value: "Todo" });
  expect(conditionOf(status, "eq", ["Todo", "Doing"])).toMatchObject({
    op: "in",
    value: ["Todo", "Doing"],
  });
  expect(conditionOf(tags, "notContains", ["x", "y"])).toMatchObject({
    op: "notIn",
    value: ["x", "y"],
  });
  expect(conditionOf(due, "between", ["2027-01-05", "2027-01-08"])).toMatchObject({
    value: ["2027-01-05", "2027-01-08"],
  });
  expect(conditionOf(due, "between", ["2027-01-05"])).toBeNull();
  expect(conditionOf(title, "isEmpty", ["left over"])).toEqual({
    type: "condition",
    propertyId: "Name",
    op: "isEmpty",
  });
});

test("a condition reads as a sentence", () => {
  const names = new Map([["u1", "Ada"]]);
  const say = (of: DatabaseProperty, op: FilterCondition["op"], value?: FilterCondition["value"]) =>
    conditionText(
      { type: "condition", propertyId: of.id, op, value },
      [status, tags, title, due, owner, id],
      names,
    );
  expect(say(status, "in", ["Todo", "Doing"])).toBe("Status is any of Todo, Doing");
  expect(say(tags, "notIn", ["x"])).toBe("Tags does not contain x");
  expect(say(due, "lte", { relative: "today", amount: 1, unit: "week" })).toBe(
    "Due is on or before one week from now",
  );
  expect(say(due, "gt", { relative: "today", amount: -3, unit: "day" })).toBe(
    "Due is after 3 days ago",
  );
  expect(say(due, "between", ["2027-01-05", "2027-01-08"])).toBe(
    "Due is between Jan 5, 2027 and Jan 8, 2027",
  );
  expect(say(owner, "in", [{ me: true }, "u1", "left"])).toBe(
    "Owner contains any of Me, Ada, someone",
  );
  expect(say(owner, "in", [{ me: true }, "u1"])).toBe("Owner contains any of Me, Ada");
  expect(say(id, "eq", 12)).toBe("ID is LYD-12");
  expect(say(title, "isNotEmpty")).toBe("Name is not empty");
});

test("a sort on a deleted property does not order the view, so it is not told", () => {
  const sorts = ["gone", "Due"].map((propertyId) => ({ propertyId, direction: "asc" as const }));
  const config = ViewConfig.parse({ sorts, filter: a });
  expect(narrowing({ config }, [status, due], new Map())).toEqual([
    "Due, ascending",
    "Status is a",
  ]);
});

test("entries are changed in place, and what the desktop nested keeps its meaning", () => {
  expect(withEntry(null, 0, a)).toEqual(group("and", a));
  expect(withEntry(a, 1, b)).toEqual(group("and", a, b));
  expect(withEntry(group("and", a, b), 0, c)).toEqual(group("and", c, b));
  expect(withEntry(group("and", a), 0, null)).toBeNull();

  // Added to "a or b", c must narrow it and not widen it.
  const either = group("or", a, b);
  expect(filterEntries(either)).toEqual([either]);
  expect(withEntry(either, 1, c)).toEqual(group("and", either, c));
  expect(withEntry(group("not", a), 1, c)).toEqual(group("and", group("not", a), c));
});

test("a filter as deep as one may be takes no more around it", () => {
  const deep = group("or", a, group("and", b, group("or", a, c)));
  expect(takesEntry(group("or", a, b), "Status")).toBe(true);
  expect(takesEntry(deep, "Status")).toBe(false);
});
