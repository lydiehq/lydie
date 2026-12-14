// Words for times, counts and sizes in the UI, one way everywhere.

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_557_600],
  ["month", 2_629_800],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
];

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();
function relativeFormat(style: "long" | "narrow"): Intl.RelativeTimeFormat {
  let format = relativeFormats.get(style);
  if (!format) {
    format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style });
    relativeFormats.set(style, format);
  }
  return format;
}

export type RelativeTimeOptions = {
  now?: number | Date;
  // "narrow": "5m ago", "3h ago", for tight rows.
  style?: "long" | "narrow";
  // Older than this (ms) reads as a date, "12 Nov".
  dateAfter?: number;
};

// "just now", "5 minutes ago", "yesterday", "in 3 hours": empty for a time that is not one.
export function formatRelativeTime(iso: string, options: RelativeTimeOptions = {}): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const now = Number(options.now ?? Date.now());
  const seconds = Math.trunc((at - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return seconds > 0 ? "in a few seconds" : "just now";
  if (options.dateAfter !== undefined && now - at > options.dateAfter) {
    return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  const [unit, size] = UNITS.find(([, size]) => abs >= size)!;
  return relativeFormat(options.style ?? "long").format(Math.trunc(seconds / size), unit);
}

// A time with its date when it is not today, and its year when not this year: "14:05",
// "12 Nov, 14:05", "12 Nov 2025, 14:05".
export function formatDateTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { day: "numeric", month: "short" }),
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

// "1 page", "1,204 pages".
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

// "12 KB", "3.4 MB", "1.2 GB": at least 1 KB.
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
