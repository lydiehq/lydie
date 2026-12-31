import { describe, expect, test } from "bun:test";

import type { DatabaseProperty, ViewGroup, ViewRow } from "../database/index.ts";
import {
  axisLabel,
  axisRange,
  compactNumber,
  dayValues,
  heatmap,
  heatmapStart,
  levels,
  measureRows,
  nextBucket,
  niceScale,
  series,
} from "./chart-model.ts";

function property(id: string, type: DatabaseProperty["type"], config = {}): DatabaseProperty {
  return {
    id,
    workspaceId: "w",
    databaseId: "d",
    name: id[0]!.toUpperCase() + id.slice(1),
    type,
    key: id,
    config,
    sortKey: "a0",
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
  } as DatabaseProperty;
}

function row(id: string, group: string | null, properties: Record<string, unknown>): ViewRow {
  return {
    id,
    title: id,
    sortKey: "a0",
    properties,
    createdAt: "",
    updatedAt: "",
    createdBy: null,
    updatedBy: null,
    group,
    subGroup: null,
    computed: {},
  };
}

const group = (key: string | null, count: number): ViewGroup => ({
  key,
  subKey: null,
  count,
  start: 0,
});

describe("measureRows", () => {
  const n = property("pages", "number");
  const done = property("done", "checkbox");
  const rows = [
    row("a", null, { pages: 10, done: true }),
    row("b", null, { pages: 30 }),
    row("c", null, { pages: "x", done: false }),
  ];
  test("count, sum, average, min, max, checked", () => {
    expect(measureRows(rows, "count", undefined)).toBe(3);
    expect(measureRows(rows, "sum", n)).toBe(40);
    expect(measureRows(rows, "average", n)).toBe(20);
    expect(measureRows(rows, "min", n)).toBe(10);
    expect(measureRows(rows, "max", n)).toBe(30);
    expect(measureRows(rows, "checked", done)).toBe(1);
  });
  test("nothing to measure", () => {
    expect(measureRows([], "sum", n)).toBe(0);
    expect(measureRows([], "average", n)).toBeNull();
    expect(measureRows(rows, "sum", undefined)).toBeNull();
  });
});

describe("series", () => {
  const status = property("status", "select", {
    options: [
      { id: "1", name: "Reading", color: "blue" },
      { id: "2", name: "Done", color: "green" },
    ],
  });
  test("counts from the groups, colours from the options", () => {
    const points = series({
      groups: [group("Reading", 3), group("Done", 5), group(null, 1)],
      rows: [],
      groupProperty: status,
      groupBy: { propertyId: "status", direction: "asc" },
      measure: "count",
      measureProperty: undefined,
      fillDates: false,
      cumulative: false,
    });
    expect(points.map((p) => [p.label, p.value, p.color])).toEqual([
      ["Reading", 3, "blue"],
      ["Done", 5, "green"],
      ["No Status", 1, "gray"],
    ]);
  });
  test("pages by title, two of one title apart", () => {
    const points = series({
      groups: [
        { ...group("p1", 2), label: "Atlas" },
        { ...group("p2", 1), label: "Atlas" },
        group(null, 1),
      ],
      rows: [],
      groupProperty: property("project", "relation"),
      groupBy: { propertyId: "project", direction: "asc" },
      measure: "count",
      measureProperty: undefined,
      fillDates: false,
      cumulative: false,
    });
    expect(points.map((p) => [p.key, p.label, p.value])).toEqual([
      ["p1", "Atlas", 2],
      ["p2", "Atlas", 1],
      [null, "No Project", 1],
    ]);
  });
  test("dates fill their gaps, leave out no date, and run cumulatively", () => {
    const date = property("date", "date");
    const points = series({
      groups: [group("2026-01", 2), group("2026-03", 1), group(null, 4)],
      rows: [],
      groupProperty: date,
      groupBy: { propertyId: "date", direction: "asc", dateBucket: "month" },
      measure: "count",
      measureProperty: undefined,
      fillDates: true,
      cumulative: true,
    });
    expect(points.map((p) => [p.label, p.value])).toEqual([
      ["Jan", 2],
      ["Feb", 2],
      ["Mar", 3],
    ]);
  });
  test("a running total grows with time when the latest date comes first", () => {
    const points = series({
      groups: [group("2026-03", 1), group("2026-01", 2)],
      rows: [],
      groupProperty: property("date", "date"),
      groupBy: { propertyId: "date", direction: "desc", dateBucket: "month" },
      measure: "count",
      measureProperty: undefined,
      fillDates: true,
      cumulative: true,
    });
    expect(points.map((p) => [p.label, p.value])).toEqual([
      ["Mar", 3],
      ["Feb", 2],
      ["Jan", 2],
    ]);
  });
  test("sums per group from the rows", () => {
    const pages = property("pages", "number");
    const points = series({
      groups: [group("Reading", 2), group("Done", 1)],
      rows: [
        row("a", "Reading", { pages: 100 }),
        row("b", "Reading", { pages: 50 }),
        row("c", "Done", { pages: 300 }),
      ],
      groupProperty: status,
      groupBy: { propertyId: "status", direction: "asc" },
      measure: "sum",
      measureProperty: pages,
      fillDates: false,
      cumulative: false,
    });
    expect(points.map((p) => p.value)).toEqual([150, 300]);
  });
});

describe("dates", () => {
  test("next bucket", () => {
    expect(nextBucket("2026-12", "month")).toBe("2027-01");
    expect(nextBucket("2026-02-28", "day")).toBe("2026-03-01");
    expect(nextBucket("2026-11-16", "week")).toBe("2026-11-23");
    expect(nextBucket("2026", "year")).toBe("2027");
  });
  test("a heatmap starts on a Monday", () => {
    // 2026-11-22 is a Sunday; its week starts 2026-11-16.
    expect(heatmapStart("2026-11-22", 1)).toBe("2026-11-16");
    expect(heatmapStart("2026-11-22", 2)).toBe("2026-11-09");
  });
});

describe("heatmap", () => {
  test("streaks, totals and future days", () => {
    const values = new Map([
      ["2026-11-18", 1],
      ["2026-11-19", 2],
      ["2026-11-20", 1],
      ["2026-11-14", 1],
    ]);
    // A Friday: the weekend is in the future.
    const h = heatmap(values, "2026-11-20", 2);
    expect(h.weeks).toHaveLength(2);
    expect(h.weeks[1]!.map((c) => c.future)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(h.total).toBe(5);
    expect(h.activeDays).toBe(4);
    expect(h.currentStreak).toBe(3);
    expect(h.longestStreak).toBe(3);
  });
  test("an empty today keeps yesterday's streak", () => {
    const values = new Map([
      ["2026-11-19", 1],
      ["2026-11-20", 1],
    ]);
    expect(heatmap(values, "2026-11-21", 2).currentStreak).toBe(2);
  });
  test("levels by quartile", () => {
    const level = levels([0, 1, 2, 3, 4, 100]);
    expect(level(0)).toBe(0);
    expect(level(1)).toBe(1);
    expect(level(100)).toBe(4);
  });
  test("done or not: a done day is a full square", () => {
    expect(levels([0, 1, 1, 0, 1])(1)).toBe(4);
    expect(levels([1, 2])(1)).toBe(2);
  });
  test("day values from groups or rows", () => {
    const done = property("done", "checkbox");
    expect(dayValues([group("2026-11-20", 3)], [], "count", undefined).get("2026-11-20")).toBe(3);
    const rows = [
      row("a", "2026-11-20", { done: true }),
      row("b", "2026-11-20", { done: true }),
      row("c", "2026-11-21", { done: false }),
    ];
    const v = dayValues([], rows, "checked", done);
    expect(v.get("2026-11-20")).toBe(2);
    expect(v.get("2026-11-21")).toBe(0);
  });
});

describe("axis", () => {
  test("nice scale", () => {
    expect(niceScale(87)).toEqual({ top: 100, step: 25 });
    expect(niceScale(4)).toEqual({ top: 4, step: 1 });
    expect(niceScale(0)).toEqual({ top: 1, step: 1 });
  });
  test("an axis of averages hugs the values", () => {
    expect(axisRange([6.8, 7.4, 7.9], false)).toEqual({ bottom: 6, top: 8, step: 0.5 });
    expect(axisRange([12, 40], true)).toEqual({ bottom: 0, top: 40, step: 10 });
    expect(axisLabel(5000, 20000)).toBe("5k");
    expect(axisLabel(5000, 8000)).toBe("5,000");
  });
  test("compact numbers", () => {
    expect(compactNumber(1234)).toBe("1,234");
    expect(compactNumber(12500)).toBe("12.5k");
    expect(compactNumber(3.25)).toBe("3.3");
    expect(compactNumber(2_400_000)).toBe("2.4M");
  });
});
