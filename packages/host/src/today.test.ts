import { expect, test } from "bun:test";

import { msLeftToday } from "./today.ts";

test("the day ends at midnight on the phone's clock", () => {
  expect(msLeftToday(new Date(2027, 0, 31, 23, 59, 30))).toBe(30_000);
  expect(msLeftToday(new Date(2027, 0, 31))).toBe(24 * 3_600_000);
});
