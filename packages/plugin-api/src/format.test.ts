import { expect, test } from "bun:test";

import { formatRelativeTime } from "./format.ts";

const now = Date.parse("2026-11-13T12:00:00Z");

test("relative times, long and narrow, and a date past the limit", () => {
  expect(formatRelativeTime("2026-11-13T11:59:10Z", { now })).toBe("just now");
  expect(formatRelativeTime("2026-11-13T12:00:20Z", { now })).toBe("in a few seconds");
  expect(formatRelativeTime("2026-11-13T09:00:00Z", { now })).toBe("3 hours ago");
  expect(formatRelativeTime("2026-11-13T12:30:00Z", { now })).toBe("in 30 minutes");
  expect(formatRelativeTime("2026-10-30T12:00:00Z", { now })).toBe("2 weeks ago");
  const narrow = { now, style: "narrow", dateAfter: 7 * 86_400_000 } as const;
  expect(formatRelativeTime("2026-11-13T11:15:00Z", narrow)).toBe("45m ago");
  expect(formatRelativeTime("2026-11-12T10:00:00Z", narrow)).toBe("yesterday");
  expect(formatRelativeTime("2026-11-09T12:00:00Z", narrow)).toBe("4d ago");
  expect(formatRelativeTime("2026-11-01T12:00:00Z", narrow)).not.toContain("ago");
  expect(formatRelativeTime("not a date", { now })).toBe("");
});
