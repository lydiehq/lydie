// The calendar day of an instant in this machine's time zone, as YYYY-MM-DD. "Today" for a person
// is their local day: `toISOString().slice(0, 10)` is the UTC day, a day off in the evening west of
// UTC (and in the morning east of it).
export function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// This device's time zone, by its IANA name.
export function deviceTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// Zones come from callers of the API too, so the caches are bounded.
const CACHED_ZONES = 50;
function cached<T>(cache: Map<string, T>, timeZone: string, make: () => T): T {
  let value = cache.get(timeZone);
  if (value === undefined) {
    value = make();
    if (cache.size >= CACHED_ZONES) cache.clear();
    cache.set(timeZone, value);
  }
  return value;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
const clockIn = (timeZone: string) =>
  cached(
    clocks,
    timeZone,
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour12: false,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      }),
  );

// A named zone. Not an offset ("+01:00"), which Postgres reads with the opposite sign.
export function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z]/.test(name)) return false;
  try {
    clockIn(name);
    return true;
  } catch {
    return false;
  }
}

// How many seconds the clocks of a zone are ahead of UTC at an instant.
function utcOffset(ms: number, timeZone: string): number {
  if (timeZone === "UTC") return 0;
  const [month, day, year, hour, minute, second] = clockIn(timeZone)
    .format(ms)
    .match(/\d+/g)!
    .map(Number) as [number, number, number, number, number, number];
  // Some engines write midnight as 24.
  const local = Date.UTC(year, month - 1, day, hour % 24, minute, second);
  return local / 1000 - Math.floor(ms / 1000);
}

// What the clocks of a zone show at an instant: "2026-03-01T00:30:00.000". Text that is no instant
// stays as it is.
export function localTime(instant: string, timeZone: string): string {
  const ms = Date.parse(instant.replace(" ", "T"));
  if (Number.isNaN(ms)) return instant;
  return new Date(ms + utcOffset(ms, timeZone) * 1000).toISOString().slice(0, -1);
}

export type ZoneOffset = {
  // The instant the clocks change to it; null: from the start.
  from: string | null;
  seconds: number;
};

const MINUTE = 60_000;
// Shorter than any time a zone has kept an offset (Morocco's Ramadan, a month).
const STEP = 14 * 86_400_000;
const AHEAD = 2 * 365 * 86_400_000;
const offsets = new Map<string, readonly ZoneOffset[]>();

// A zone's offsets since 1970, oldest first, for engines that can only add a fixed one (SQLite).
export function zoneOffsets(timeZone: string): readonly ZoneOffset[] {
  return cached(offsets, timeZone, () => {
    const until = Date.now() + AHEAD;
    let seconds = utcOffset(0, timeZone);
    const out: ZoneOffset[] = [{ from: null, seconds }];
    for (let start = 0; start < until; start += STEP) {
      const next = utcOffset(start + STEP, timeZone);
      if (next === seconds) continue;
      let before = start;
      let after = start + STEP;
      while (after - before > MINUTE) {
        const middle = before + Math.floor((after - before) / 2 / MINUTE) * MINUTE;
        if (utcOffset(middle, timeZone) === seconds) before = middle;
        else after = middle;
      }
      out.push({ from: new Date(after).toISOString(), seconds: next });
      seconds = next;
    }
    return out;
  });
}
