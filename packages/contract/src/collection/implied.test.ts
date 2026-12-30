import { describe, expect, test } from "bun:test";

import type { DatabaseProperty, FilterCondition, FilterNode, GroupBy } from "../database/index.ts";
import { groupedValues, groupMoveValues, impliedValues } from "./implied.ts";

const T = "2026-11-13T00:00:00.000Z";
const prop = (id: string, name: string, type: DatabaseProperty["type"]): DatabaseProperty => ({
  id,
  workspaceId: "ws",
  databaseId: "db",
  name,
  type,
  key: name,
  config: {},
  sortKey: id,
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});
const status = prop("P1", "Status", "status");
const tags = prop("P2", "Tags", "multiSelect");
const owner = prop("P3", "Owner", "person");
const formula = prop("P4", "Late", "formula");
const due = prop("P5", "Due", "date");
const properties = [status, tags, owner, formula, due];
const condition = (
  propertyId: string,
  op: FilterCondition["op"],
  value: FilterCondition["value"],
): FilterCondition => ({ type: "condition", propertyId, op, value });
const group = (combinator: "and" | "or" | "not", ...children: FilterNode[]): FilterNode => ({
  type: "group",
  combinator,
  children,
});

describe("values a personal view implies for a new page", () => {
  test("and-joined conditions that pin one value", () => {
    const filter: FilterNode = {
      type: "group",
      combinator: "and",
      children: [
        { type: "condition", propertyId: "P1", op: "eq", value: "Todo" },
        { type: "condition", propertyId: "P2", op: "in", value: ["a"] },
        { type: "condition", propertyId: "P3", op: "contains", value: { me: true } },
        { type: "condition", propertyId: "P4", op: "eq", value: "x" },
      ],
    };
    expect(impliedValues(filter, properties, { me: "U1" })).toEqual({
      P1: "Todo",
      P2: ["a"],
      P3: ["U1"],
    });
    expect(impliedValues(filter, properties, { me: null })).toEqual({ P1: "Todo", P2: ["a"] });
  });

  const todo = condition("P1", "eq", "Todo");
  test.each<[string, FilterNode, Record<string, unknown>]>([
    ["either of two conditions", group("or", todo, condition("P2", "contains", "a")), {}],
    ["an excluded value", group("not", todo), {}],
    ["the only condition of an or-group", group("or", todo), { P1: "Todo" }],
    ["any of several values", condition("P1", "in", ["A", "B"]), { P1: "A" }],
    [
      "any of several, one of them set",
      group("and", condition("P1", "eq", "B"), condition("P1", "in", ["A", "B"])),
      { P1: "B" },
    ],
    [
      "every value a list has to contain",
      group("and", condition("P2", "contains", "x"), condition("P2", "contains", "y")),
      { P2: ["x", "y"] },
    ],
    ["a date's bound", condition("P5", "gte", "2026-11-15"), { P5: "2026-11-15" }],
    [
      "a date within its bound",
      group("and", condition("P5", "eq", "2026-11-20"), condition("P5", "gte", "2026-11-15")),
      { P5: "2026-11-20" },
    ],
    ["a date not chosen yet", condition("P5", "eq", ""), {}],
    ["a range with one end", condition("P5", "between", ["2026-11-15", ""]), {}],
  ])("%s", (_, filter, expected) => {
    expect(impliedValues(filter, properties, { me: null })).toEqual(expected as never);
  });

  test("a group adds to what the filter implies", () => {
    const by = (propertyId: string): GroupBy => ({ propertyId, direction: "asc" });
    expect(
      groupedValues(
        properties,
        [
          [by("P2"), "Home"],
          [by("P5"), "2026-11"],
        ],
        { P2: ["Work"], P5: "2026-11-20" },
      ),
    ).toEqual({ P2: ["Work", "Home"], P5: "2026-11-20" });
  });

  test("the group a page is created in", () => {
    expect(
      groupedValues(properties, [
        [{ propertyId: "P1", direction: "asc" }, "Done"],
        [{ propertyId: "P2", direction: "asc" }, "b"],
      ]),
    ).toEqual({ P1: "Done", P2: ["b"] });
  });
});

describe("moving between groups of a personal grouping", () => {
  test("a single value is replaced, a list keeps its other values", () => {
    expect(
      groupMoveValues(properties, { Tags: ["a", "c"] }, [
        { groupBy: { propertyId: "P2", direction: "asc" }, key: "b", from: "a" },
      ]),
    ).toEqual({ set: { P2: ["c", "b"] }, unset: [] });
    expect(
      groupMoveValues(properties, {}, [
        { groupBy: { propertyId: "P1", direction: "asc" }, key: null },
      ]),
    ).toEqual({ set: {}, unset: ["P1"] });
  });

  test.each([
    ["month", "2026-12", "2026-11-15T14:00/2026-11-17T16:00", "2026-12-15T14:00/2026-12-17T16:00"],
    ["month", "2027-02", "2027-01-31", "2027-02-28"],
    ["year", "2027", "2028-02-29T09:00", "2027-02-28T09:00"],
    // Wednesday to the Wednesday of the week that starts on Monday the 23rd.
    ["week", "2026-11-23", "2026-11-18", "2026-11-25"],
    ["day", "2026-11-20", "2026-11-18T08:30", "2026-11-20T08:30"],
    ["month", "2026-12", null, "2026-12-01"],
  ] as const)("a date moved to another %s (%s) keeps the rest", (dateBucket, key, from, to) => {
    expect(
      groupMoveValues(properties, { Due: from }, [
        { groupBy: { propertyId: "P5", direction: "asc", dateBucket }, key },
      ]),
    ).toEqual({ set: { P5: to }, unset: [] });
  });

  test("a page made in a view of the pages linked to this one is linked to it", () => {
    const invoice = prop("P9", "Invoice", "relation");
    const filter: FilterNode = {
      type: "condition",
      propertyId: "P9",
      op: "contains",
      value: { thisPage: true },
    };
    expect(impliedValues(filter, [invoice], { me: null, thisPage: "D1" })).toEqual({ P9: ["D1"] });
    expect(impliedValues(filter, [invoice], { me: null })).toEqual({});
  });

  test("computed groups cannot be moved into", () => {
    expect(
      groupMoveValues(properties, {}, [
        { groupBy: { propertyId: "P4", direction: "asc" }, key: "x" },
      ]),
    ).toBeNull();
  });
});
