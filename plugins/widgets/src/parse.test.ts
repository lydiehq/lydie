import { describe, expect, test } from "bun:test";

import {
  daysUntil,
  greeting,
  isWidgetTarget,
  parseWidget,
  periodProgress,
  weeksLived,
} from "./parse.ts";

describe("parseWidget", () => {
  test("names and arguments", () => {
    expect(parseWidget("clock.widget")).toEqual({ kind: "clock" });
    expect(parseWidget("progress.widget")).toEqual({ kind: "progress", period: "year" });
    expect(parseWidget("Progress.widget#Month")).toEqual({ kind: "progress", period: "month" });
    expect(parseWidget("countdown.widget#2026-12-24 Christmas Eve")).toEqual({
      kind: "countdown",
      date: "2026-12-24",
      label: "Christmas Eve",
    });
    expect(parseWidget("life.widget#1994-03-14")).toEqual({
      kind: "life",
      born: "1994-03-14",
      years: 90,
    });
    expect(parseWidget("life.widget#1994-03-14 80")?.kind).toBe("life");
  });
  test("what it does not know", () => {
    expect(parseWidget("weather.widget")).toBeNull();
    expect(parseWidget("countdown.widget#soon")).toBeNull();
    expect(parseWidget("progress.widget#decade")).toBeNull();
    expect(parseWidget("Tasks.base")).toBeNull();
    expect(isWidgetTarget("clock.widget")).toBe(true);
    expect(isWidgetTarget("Notes/clock")).toBe(false);
  });
});

describe("time", () => {
  // Sunday 22 November 2026, 18:30 local time.
  const now = new Date(2026, 10, 22, 18, 30);
  test("progress of a period", () => {
    const year = periodProgress("year", now);
    expect(year.name).toBe("2026");
    expect(year.left).toBe(39);
    expect(year.share).toBeGreaterThan(0.89);
    expect(year.share).toBeLessThan(0.9);
    expect(periodProgress("week", now).left).toBe(0);
    expect(periodProgress("day", now)).toMatchObject({ left: 6, leftUnit: "hours" });
    expect(periodProgress("month", now).name).toBe("November");
  });
  test("days until and weeks lived", () => {
    expect(daysUntil("2026-12-24", now)).toBe(32);
    expect(daysUntil("2026-11-22", now)).toBe(0);
    expect(daysUntil("2026-11-20", now)).toBe(-2);
    expect(weeksLived("2026-11-01", now)).toBe(3);
  });
  test("greeting", () => {
    expect(greeting(now)).toBe("Good evening");
    expect(greeting(new Date(2026, 10, 22, 9))).toBe("Good morning");
  });
});
