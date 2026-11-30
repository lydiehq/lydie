import { expect, test } from "bun:test";

import { localDay } from "./dates.ts";

test("localDay is the day in local time, not UTC", () => {
  expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  expect(localDay(new Date(2026, 11, 31, 0, 1))).toBe("2026-12-31");
});
