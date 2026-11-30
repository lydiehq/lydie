// The calendar day of an instant in this machine's time zone, as YYYY-MM-DD. "Today" for a person
// is their local day: `toISOString().slice(0, 10)` is the UTC day, a day off in the evening west of
// UTC (and in the morning east of it).
export function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
