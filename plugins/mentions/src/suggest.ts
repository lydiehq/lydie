// What `@` offers: dates ("today", "fri", "2026-12-01"), reminders ("remind fri 9am"), people
// (hosted workspaces) and pages. Stored portably (see the plugin's AGENTS.md): a page or a date is
// a wiki link (`[[Page]]`, `[[2026-11-13]]`), a person a Markdown link `[@Name](lydie:user/<id>)`,
// a reminder a Markdown link `[Fri 20 Dec 2026, 09:00](lydie:remind/2026-12-20T09:00+01:00)`.
import {
  addDays,
  formatDate,
  parseDate,
  REMINDER_DEFAULT_TIME,
  reminderLabel,
  startOfDay,
} from "@lydie/plugin-api";

export type Mention =
  | { kind: "date"; label: string; date: Date }
  | { kind: "reminder"; label: string; at: Date }
  | { kind: "person"; label: string; userId: string; detail?: string }
  | { kind: "page"; label: string; title: string };

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const PERSON_SCHEME = "lydie:user/";

export function personHref(userId: string) {
  return `${PERSON_SCHEME}${encodeURIComponent(userId)}`;
}

export function userIdOf(href: string): string | null {
  return href.startsWith(PERSON_SCHEME)
    ? decodeURIComponent(href.slice(PERSON_SCHEME.length))
    : null;
}

// Dates a query names: relative words, weekdays (the next one), or a date in `format`/ISO.
export function dateMentions(query: string, now: Date, format: string): Mention[] {
  const q = query.trim().toLowerCase();
  const today = startOfDay(now);
  const named: [string, Date][] = [
    ["today", today],
    ["tomorrow", addDays(today, 1)],
    ["yesterday", addDays(today, -1)],
  ];
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today, i);
    named.push([WEEKDAYS[day.getDay()]!, day]);
  }
  const out: Mention[] = [];
  for (const [word, date] of named) {
    if (q && !word.startsWith(q)) continue;
    if (!q && !["today", "tomorrow", "yesterday"].includes(word)) continue;
    const label = `${word[0]!.toUpperCase()}${word.slice(1)} · ${formatDate(date, format)}`;
    if (!out.some((m) => m.kind === "date" && m.date.getTime() === date.getTime()))
      out.push({ kind: "date", label, date });
  }
  const exact = parseDate(query, format) ?? parseDate(query, "YYYY-MM-DD");
  if (exact) out.unshift({ kind: "date", label: formatDate(exact, format), date: exact });
  return out;
}

const REMIND = "remind";
const [DEFAULT_HOUR, DEFAULT_MINUTE] = REMINDER_DEFAULT_TIME.split(":").map(Number) as [
  number,
  number,
];

const UNITS: [RegExp, number][] = [
  [/^(m|mins?|minutes?)$/, 60_000],
  [/^(h|hrs?|hours?)$/, 3_600_000],
  [/^(d|days?)$/, 86_400_000],
  [/^(w|weeks?)$/, 7 * 86_400_000],
];

function dayOf(word: string, today: Date): Date | null {
  if (word === "today") return today;
  if (word === "tomorrow" || word === "tmr") return addDays(today, 1);
  if (word.length >= 3) {
    for (let i = 1; i <= 7; i++) {
      const day = addDays(today, i);
      if (WEEKDAYS[day.getDay()]!.startsWith(word)) return day;
    }
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(word) ? parseDate(word, "YYYY-MM-DD") : null;
}

function timeOf(word: string, meridiem: string | undefined): [number, number] | null {
  if (word === "noon") return [12, 0];
  if (word === "midnight") return [0, 0];
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)?$/.exec(word);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3] ?? meridiem;
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? null : [hour, minute];
}

// The instant a phrase names: a day ("tomorrow", "fri", "2026-12-20"), a time ("9", "9:30pm",
// "14:00", "noon"), both, or a span from now ("in 2 hours", "30m", "3 days"). Null when any word
// is not understood. A day alone is at the default hour; a time alone is its next occurrence.
export function parseWhen(phrase: string, now: Date): Date | null {
  const words = phrase
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !["at", "on", "me", "in"].includes(w));
  if (words.length === 0) return null;
  const today = startOfDay(now);

  const span = /^(\d{1,3})([a-z]+)?$/.exec(words[0]!);
  const unitWord = span?.[2] ?? (span ? words[1] : undefined);
  const unit = unitWord ? UNITS.find(([re]) => re.test(unitWord)) : undefined;
  if (span && unit && words.length === (span[2] ? 1 : 2)) {
    const amount = Number(span[1]) * unit[1];
    if (unit[1] < 86_400_000) return new Date(now.getTime() + amount);
    const day = addDays(today, Math.round(amount / 86_400_000));
    day.setHours(DEFAULT_HOUR, DEFAULT_MINUTE);
    return day;
  }

  let day: Date | null = null;
  let time: [number, number] | null = null;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = words[i + 1];
    const asDay: Date | null = day ? null : dayOf(word, today);
    if (asDay) {
      day = asDay;
      continue;
    }
    const meridiem = next === "am" || next === "pm" ? next : undefined;
    const asTime: [number, number] | null = time ? null : timeOf(word, meridiem);
    if (!asTime) return null;
    time = asTime;
    if (meridiem) i++;
  }
  if (day && !time) {
    if (day.getTime() !== today.getTime()) time = [DEFAULT_HOUR, DEFAULT_MINUTE];
    else {
      const soon = new Date(now.getTime() + 90 * 60_000);
      soon.setMinutes(0, 0, 0);
      return soon;
    }
  }
  const at = new Date(day ?? today);
  at.setHours(time![0], time![1], 0, 0);
  if (!day && at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

// "remind", then when: "remind fri 9am". Without a time, a few usual ones.
export function reminderMentions(query: string, now: Date): Mention[] {
  const [first = "", ...rest] = query.trim().toLowerCase().split(/\s+/);
  if (first.length < 3 || !REMIND.startsWith(first)) return [];
  const item = (at: Date): Mention => ({
    kind: "reminder",
    label: `Remind me · ${reminderLabel(at)}`,
    at,
  });
  if (rest.length > 0) {
    const at = first === REMIND ? parseWhen(rest.join(" "), now) : null;
    return at ? [item(at)] : [];
  }
  const monday = parseWhen("monday", now)!;
  const usual = [parseWhen("1 hour", now)!, parseWhen("tomorrow", now)!];
  if (monday.getTime() !== usual[1]!.getTime()) usual.push(monday);
  return usual.map(item);
}

// What follows `@` up to the cursor: one word, or "remind" and the few words saying when.
export const MENTION_QUERY = /(?:^|\s)@(remind(?: [^@\n]{0,40})?|[^\s@]*)$/;
