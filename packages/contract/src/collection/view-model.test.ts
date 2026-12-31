import { afterEach, describe, expect, test } from "bun:test";

import type { DatabaseDefinition, DatabaseProperty, ViewRow } from "../database/index.ts";
import { rowsByDay } from "../screens/collection/calendar.ts";
import { groupsSpanYears } from "./group-order.ts";
import { valueText } from "./values.ts";
import {
  allColumns,
  calendarColumns,
  groupLabel,
  movedColumns,
  summarize,
  tableItems,
  visibleColumns,
  withColumn,
} from "./view-model.ts";
import { prefixSums, visibleColumns as columnRange, visibleRange, windowFor } from "./virtual.ts";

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
const title = prop("P0", "Name", "title");
const num = prop("P1", "Points", "number");
const done = prop("P2", "Done", "checkbox");
const due = prop("P3", "Due", "date");

const definition = {
  database: { id: "db" },
  properties: [num, title, done, due],
  views: [],
} as unknown as DatabaseDefinition;
const view = (
  columns: { propertyId: string; visible: boolean; width?: number }[],
  type = "table",
) => ({ id: "v", type, config: { columns } }) as unknown as Parameters<typeof allColumns>[1];

const row = (properties: Record<string, unknown>): ViewRow => ({
  id: crypto.randomUUID(),
  title: "r",
  sortKey: "a",
  properties,
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: null,
  subGroup: null,
  computed: {},
});

describe("a created time", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone ?? "UTC";
  });
  const created = prop("P4", "Created", "createdTime");

  test("reads as this device's time, in its cell, its summary and on the calendar", () => {
    process.env.TZ = "Europe/Copenhagen";
    const page = { ...row({}), createdAt: "2026-02-28T23:30:00.000Z" };
    expect(valueText(created, page.createdAt)).toBe("Mar 1, 2026 00:30");
    expect(summarize("Latest", created, [page])).toBe("Mar 1, 2026 00:30");
    expect([...rowsByDay(created, [page], ["2026-02-28", "2026-03-01"]).keys()]).toEqual([
      "2026-03-01",
    ]);
  });

  test("leaves a date property as it is written", () => {
    process.env.TZ = "Europe/Copenhagen";
    expect(valueText(due, "2026-02-28T23:30")).toBe("Feb 28, 2026 23:30");
  });
});

test("date groups read as in a chart, and say their year where there are several", () => {
  const labels = (...keys: (string | null)[]) =>
    keys.map((key) => groupLabel(key, due, undefined, groupsSpanYears(due, keys)));
  expect(labels("2026-11", "2026-12", null)).toEqual(["Nov", "Dec", "No Due"]);
  expect(labels("2026-12", "2027-01")).toEqual(["Dec ’26", "Jan ’27"]);
  expect(labels("2026-12-07", "2026-12-28")).toEqual(["Dec 7", "Dec 28"]);
  expect(labels("2026-12-28", "2027-01-04")).toEqual(["Dec 28 ’26", "Jan 4 ’27"]);
  expect(labels("2026", "2027")).toEqual(["2026", "2027"]);
});

describe("columns", () => {
  test("title first, listed order, unlisted after, hidden kept out of the visible ones", () => {
    const v = view([
      { propertyId: "P2", visible: true, width: 90 },
      { propertyId: "P1", visible: false },
    ]);
    expect(allColumns(definition, v).map((c) => c.property.name)).toEqual([
      "Name",
      "Done",
      "Points",
      "Due",
    ]);
    expect(visibleColumns(definition, v).map((c) => c.property.name)).toEqual([
      "Name",
      "Done",
      "Due",
    ]);
    expect(allColumns(definition, v)[1]!.width).toBe(90);
  });

  test("a calendar shows only the properties listed as visible", () => {
    const v = view([{ propertyId: "P2", visible: true }], "calendar");
    expect(allColumns(definition, v).map((c) => [c.property.name, c.visible])).toEqual([
      ["Name", true],
      ["Done", true],
      ["Points", false],
      ["Due", false],
    ]);
    expect(calendarColumns(definition, view([], "calendar"), "P3")).toEqual([]);
    const ticked = view(
      [
        { propertyId: "P3", visible: true },
        { propertyId: "P1", visible: true },
        { propertyId: "P2", visible: false },
      ],
      "calendar",
    );
    expect(calendarColumns(definition, ticked, "P3").map((c) => c.property.name)).toEqual([
      "Points",
    ]);
    // Ticking one in the menu lists the rest as hidden, so the calendar keeps them out.
    const next = withColumn(allColumns(definition, view([], "calendar")), "P1", { visible: true });
    expect(next.filter((c) => c.visible).map((c) => c.propertyId)).toEqual(["P0", "P1"]);
  });

  test("hiding, resizing and moving keep every column listed", () => {
    const columns = allColumns(definition, view([]));
    expect(
      withColumn(columns, "P1", { visible: false }).find((c) => c.propertyId === "P1"),
    ).toEqual({
      propertyId: "P1",
      visible: false,
    });
    expect(movedColumns(columns, "P3", "P1").map((c) => c.propertyId)).toEqual([
      "P0",
      "P3",
      "P1",
      "P2",
    ]);
    expect(movedColumns(columns, "P1", null).map((c) => c.propertyId)).toEqual([
      "P0",
      "P2",
      "P3",
      "P1",
    ]);
  });
});

describe("table items", () => {
  test("ungrouped: every row, then New", () => {
    const items = tableItems(3, [], false, []);
    expect(items.map((i) => i.kind)).toEqual(["row", "row", "row", "add"]);
  });

  test("grouped: header, rows, New per group; collapsed groups hide their rows", () => {
    const groups = [
      { key: "a", subKey: null, count: 2, start: 0 },
      { key: null, subKey: null, count: 1, start: 2 },
    ];
    const items = tableItems(3, groups, true, [null]);
    expect(items.map((i) => (i.kind === "row" ? i.position : i.kind))).toEqual([
      "group",
      0,
      1,
      "add",
      "group",
    ]);
  });
});

describe("summaries", () => {
  const rows = [
    row({ Points: 3, Done: true, Due: "2026-01-05" }),
    row({ Points: 5 }),
    row({ Due: "2025-12-01/2026-01-01" }),
  ];
  test("numbers, checkboxes, counts and dates", () => {
    expect(summarize("Sum", num, rows)).toBe("8");
    expect(summarize("Average", num, rows)).toBe("4");
    expect(summarize("Median", num, rows)).toBe("4");
    expect(summarize("Range", num, rows)).toBe("2");
    expect(summarize("Empty", num, rows)).toBe("1");
    expect(summarize("Count", num, rows)).toBe("3");
    expect(summarize("PercentChecked", done, rows)).toBe("33%");
    expect(summarize("Earliest", due, rows)).toBe("Dec 1, 2025");
    expect(summarize("Latest", due, rows)).toBe("Jan 5, 2026");
  });
  test("in the column's number format", () => {
    const as = (config: DatabaseProperty["config"]) => ({ ...num, config });
    const euro = as({ numberFormat: "currency", currency: "EUR" });
    expect(summarize("Sum", euro, rows)).toBe("€8.00");
    expect(summarize("Max", euro, rows)).toBe("€5.00");
    expect(summarize("Count", euro, rows)).toBe("3");
    const shares = [row({ Points: 1 / 6 }), row({ Points: 1 / 3 })];
    expect(summarize("Average", as({ numberFormat: "percent" }), shares)).toBe("25%");
    expect(summarize("Average", num, shares)).toBe("0.25");
    // Whole numbers still average to a fraction.
    const ratings = [row({ Points: 4 }), row({ Points: 5 })];
    expect(summarize("Average", as({ numberFormat: "integer" }), ratings)).toBe("4.5");
  });
});

describe("windowing", () => {
  test("visible range with overscan", () => {
    expect(visibleRange(0, 340, 34, 100, 2)).toEqual({ start: 0, end: 12 });
    expect(visibleRange(3400, 340, 34, 100, 2)).toEqual({ start: 98, end: 100 });
  });

  test("windows align to pages and stay within the contract's limit", () => {
    expect(windowFor(0, 20)).toEqual({ offset: 0, limit: 200 });
    expect(windowFor(250, 280)).toEqual({ offset: 100, limit: 300 });
    expect(windowFor(4990, 5000, 5000)).toEqual({ offset: 4800, limit: 200 });
    expect(windowFor(0, 5000).limit).toBe(1000);
  });

  test("visible columns from prefix sums", () => {
    const offsets = prefixSums([100, 100, 100, 100, 100]);
    expect(columnRange(offsets, 150, 120, 0)).toEqual({ start: 1, end: 3 });
  });
});
