import { parseReminderHref, reminderHref, reminderLabel } from "@lydie/plugin-api";
import type { Reminder } from "@lydie/plugin-api";

export function splitByDue(
  reminders: readonly Reminder[],
  now: number,
): { due: Reminder[]; upcoming: Reminder[] } {
  const due: Reminder[] = [];
  const upcoming: Reminder[] = [];
  for (const r of reminders) (Date.parse(r.at) <= now ? due : upcoming).push(r);
  return { due, upcoming };
}

// When the next reminder comes due, or null when none is ahead.
export function nextDue(reminders: readonly Reminder[], now: number): number | null {
  let next: number | null = null;
  for (const r of reminders) {
    const at = Date.parse(r.at);
    if (at > now && (next === null || at < next)) next = at;
  }
  return next;
}

export type Snooze = { id: string; label: string; at: (now: Date) => Date };

function dayAt(now: Date, days: number, hour: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
}

export const SNOOZES: readonly Snooze[] = [
  { id: "hour", label: "In 1 hour", at: (now) => new Date(now.getTime() + 3_600_000) },
  { id: "evening", label: "This evening", at: (now) => dayAt(now, 0, 18) },
  { id: "tomorrow", label: "Tomorrow morning", at: (now) => dayAt(now, 1, 9) },
  { id: "week", label: "In a week", at: (now) => dayAt(now, 7, 9) },
];

export function snoozesAt(now: Date): Snooze[] {
  return SNOOZES.filter((s) => s.at(now).getTime() > now.getTime() + 10 * 60_000);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The edits that move a reminder in its page: every link with its target gets the new time, in
// its text and its target. Empty when the page no longer has it.
export function snoozeEdits(
  markdown: string,
  ref: string,
  at: Date,
): { oldStr: string; newStr: string; replaceAll: true }[] {
  const who = parseReminderHref(ref)?.for ?? null;
  const link = new RegExp(`\\[[^\\]\\n]*\\]\\(<?${escape(ref)}>?\\)`, "g");
  const written = new Set(markdown.match(link) ?? []);
  const newStr = `[${reminderLabel(at)}](${reminderHref(at, who)})`;
  return [...written].map((oldStr) => ({ oldStr, newStr, replaceAll: true as const }));
}

// "in 3 days", "tomorrow", "2 hours ago".
export function fromNow(at: number, now: number, locale?: string): string {
  const minutes = Math.round((at - now) / 60_000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  if (Math.abs(minutes) < 60 * 24) return format.format(Math.round(minutes / 60), "hour");
  return format.format(Math.round(minutes / (60 * 24)), "day");
}
