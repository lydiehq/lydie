// Widgets are embeds named like files: `![[countdown.widget#2026-12-24 Christmas]]`. The name says
// which widget, the part after `#` is its argument. Another Markdown tool shows the embed as a
// missing file with that name, which still reads as what it is.

export type Widget =
  | { kind: "clock" }
  | { kind: "progress"; period: Period }
  | { kind: "countdown"; date: string; label: string }
  | { kind: "life"; born: string; years: number };

export type Period = "day" | "week" | "month" | "year";

const PERIODS: readonly Period[] = ["day", "week", "month", "year"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isWidgetTarget(target: string): boolean {
  return /^[a-z-]+\.widget(?:#.*)?$/i.test(target.trim());
}

// What a target draws; null for a widget name Lydie does not know or an argument that is wrong.
export function parseWidget(target: string): Widget | null {
  const m = /^([a-z-]+)\.widget(?:#(.*))?$/i.exec(target.trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  const arg = (m[2] ?? "").trim();
  switch (name) {
    case "clock":
      return { kind: "clock" };
    case "progress": {
      const period = (arg.toLowerCase() || "year") as Period;
      return PERIODS.includes(period) ? { kind: "progress", period } : null;
    }
    case "countdown": {
      const [date = "", ...rest] = arg.split(/\s+/);
      return DATE.test(date) ? { kind: "countdown", date, label: rest.join(" ") } : null;
    }
    case "life": {
      const [born = "", years = "90"] = arg.split(/\s+/);
      const n = Number(years);
      return DATE.test(born) && Number.isInteger(n) && n >= 10 && n <= 120
        ? { kind: "life", born, years: n }
        : null;
    }
    default:
      return null;
  }
}

// ---- Time, from a local clock reading (pure: `now` is passed in)

const DAY = 86_400_000;

function startOf(period: Period, now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (period === "month") d.setDate(1);
  if (period === "year") d.setMonth(0, 1);
  return d;
}

function endOf(period: Period, start: Date): Date {
  const d = new Date(start);
  if (period === "day") d.setDate(d.getDate() + 1);
  if (period === "week") d.setDate(d.getDate() + 7);
  if (period === "month") d.setMonth(d.getMonth() + 1);
  if (period === "year") d.setFullYear(d.getFullYear() + 1);
  return d;
}

export type Progress = {
  // 0..1 of the period gone.
  share: number;
  // What is left, in the unit that reads best: hours of a day, days otherwise.
  left: number;
  leftUnit: "hours" | "days";
  name: string;
};

export function periodProgress(period: Period, now: Date): Progress {
  const start = startOf(period, now);
  const end = endOf(period, start);
  const share = (now.getTime() - start.getTime()) / (end.getTime() - start.getTime());
  const name =
    period === "year"
      ? String(now.getFullYear())
      : period === "month"
        ? now.toLocaleDateString("en-GB", { month: "long" })
        : period === "week"
          ? "This week"
          : "Today";
  if (period === "day")
    return {
      share,
      left: Math.ceil((end.getTime() - now.getTime()) / 3_600_000),
      leftUnit: "hours",
      name,
    };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return {
    share,
    left: Math.round((end.getTime() - today.getTime()) / DAY) - 1,
    leftUnit: "days",
    name,
  };
}

// Whole days from today to the date (negative once it has passed), by the local calendar.
export function daysUntil(date: string, now: Date): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const target = Date.UTC(y, m - 1, d);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / DAY);
}

// Weeks lived since the date of birth.
export function weeksLived(born: string, now: Date): number {
  return Math.max(0, Math.floor(-daysUntil(born, now) / 7));
}

export function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}
