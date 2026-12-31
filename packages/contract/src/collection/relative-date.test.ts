import { expect, test } from "bun:test";

import type { RelativeDate } from "../database/index.ts";
import { resolveScalar } from "./relative-date.ts";

test.each<[string, RelativeDate, string]>([
  ["2026-03-31", { relative: "today", amount: -1, unit: "month" }, "2026-02-28"],
  ["2026-01-31", { relative: "today", amount: 1, unit: "month" }, "2026-02-28"],
  ["2028-02-29", { relative: "today", amount: 1, unit: "year" }, "2029-02-28"],
  ["2026-01-15", { relative: "today", amount: -1, unit: "month" }, "2025-12-15"],
  ["2026-03-31", { relative: "today", amount: 1, unit: "week" }, "2026-04-07"],
  ["2026-03-31", { relative: "now", amount: -1, unit: "month" }, "2026-02-28T10:00:00.000Z"],
])("on %s, %j is %s", (today, value, expected) => {
  const now = Date.parse(`${today}T10:00:00.000Z`);
  expect(resolveScalar(value, { me: null, now, today })).toBe(expected);
});
