const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type Clock = {
  now(): number;
  // A day in the person's own way of writing one, with the year where it is another.
  dayText(timestamp: string): string;
};

// How long ago, and from a week on the day.
export function ago(at: string, { now, dayText }: Clock): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return "";
  const passed = now() - time;
  if (passed < MINUTE) return "now";
  if (passed < HOUR) return `${Math.floor(passed / MINUTE)} min`;
  if (passed < DAY) return `${Math.floor(passed / HOUR)} h`;
  if (passed < 7 * DAY) return `${Math.floor(passed / DAY)} d`;
  return dayText(at);
}
