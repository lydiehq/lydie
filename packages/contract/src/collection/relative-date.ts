import type { FilterScalar, RelativeDate } from "../database/index.ts";

// What "me", "today" and "now" in a filter stand for.
export type FilterClock = {
  me: string | null;
  now: number;
  // The person's local date, YYYY-MM-DD.
  today: string;
};

const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

// A month without the day ends on its last one: a month before Mar 31 is Feb 28.
export function addMonths(ms: number, months: number): Date {
  const date = new Date(ms);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date;
}

function shifted(ms: number, amount: number, unit: NonNullable<RelativeDate["unit"]>): Date {
  if (unit !== "month" && unit !== "year") return new Date(ms + amount * UNIT_MS[unit]);
  return addMonths(ms, amount * (unit === "year" ? 12 : 1));
}

// A filter value with "me" and relative dates resolved.
export function resolveScalar(
  value: FilterScalar,
  clock: FilterClock,
): string | number | boolean | null {
  if (typeof value !== "object") return value;
  if ("me" in value) return clock.me;
  const { relative, amount = 0, unit = "day" } = value;
  if (relative === "now") return shifted(clock.now, amount, unit).toISOString();
  // Days have no hours to add.
  if (amount === 0 || unit === "minute" || unit === "hour") return clock.today;
  return shifted(Date.parse(`${clock.today}T00:00:00Z`), amount, unit)
    .toISOString()
    .slice(0, 10);
}
