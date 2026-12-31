import { describe, expect, test } from "bun:test";

import { isTimeZone, localTime, zoneOffsets } from "./dates.ts";

describe("localTime", () => {
  test.each([
    ["2026-02-28T23:30:00.000Z", "Europe/Copenhagen", "2026-03-01T00:30:00.000"],
    ["2026-07-01T22:30:00.000Z", "Europe/Copenhagen", "2026-07-02T00:30:00.000"],
    ["2026-03-01T04:59:59.999Z", "America/New_York", "2026-02-28T23:59:59.999"],
    ["2026-02-28T18:30:00.000Z", "Asia/Kolkata", "2026-03-01T00:00:00.000"],
    ["2026-02-28 23:30:00.000Z", "Europe/Copenhagen", "2026-03-01T00:30:00.000"],
    ["2026-02-28T23:30:00.000Z", "UTC", "2026-02-28T23:30:00.000"],
    ["", "Europe/Copenhagen", ""],
  ])("%s in %s is %s", (instant, zone, local) => {
    expect(localTime(instant, zone)).toBe(local);
  });
});

test("a zone's offsets change when its clocks do", () => {
  const of2026 = zoneOffsets("Europe/Copenhagen").filter((o) => o.from?.startsWith("2026"));
  expect(of2026).toEqual([
    { from: "2026-03-29T01:00:00.000Z", seconds: 7200 },
    { from: "2026-10-25T01:00:00.000Z", seconds: 3600 },
  ]);
  expect(zoneOffsets("Asia/Kolkata")).toEqual([{ from: null, seconds: 19_800 }]);
});

test("a time zone is a name the engine knows, not an offset", () => {
  expect(["Europe/Copenhagen", "UTC", "Mars/Base", "+01:00", ""].map(isTimeZone)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});
