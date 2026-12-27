// A column's summary (a table's footer) over the values of a view's pages. `summaryValue` defines
// what each summary is; the view engines compute the same in SQL for the summaries
// `engineSummarizes` admits and return them in a view's `summaries`, and parity tests hold them to
// this function.
import type { PropertyType } from "./entities.ts";

export const SUMMARY_NAMES = [
  "Count",
  "Filled",
  "Empty",
  "Unique",
  "Sum",
  "Average",
  "Median",
  "Min",
  "Max",
  "Range",
  "Checked",
  "Unchecked",
  "PercentChecked",
  "Earliest",
  "Latest",
] as const;
export type SummaryName = (typeof SUMMARY_NAMES)[number];

// A number (counts, sums; PercentChecked as a fraction of 1), a date's start or a timestamp
// (Earliest, Latest), or null when there is nothing to summarise (an average of no numbers).
export type SummaryValue = number | string | null;

const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

// A date value's start: "2026-01-02" of "2026-01-02/2026-01-05".
function dateStart(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  const slash = v.indexOf("/", 10);
  return slash === -1 ? v : v.slice(0, slash);
}

// `values`: one per page, as the page holds it (the stored JSON value, or the title, timestamp or
// author of the document). Undefined for a name that is no summary.
export function summaryValue(
  name: string,
  type: PropertyType,
  values: readonly unknown[],
): SummaryValue | undefined {
  const filled = values.filter((v) => !isEmpty(v));
  const numbers = filled.flatMap((v) => (typeof v === "number" ? [v] : []));
  const sorted = [...numbers].sort((a, b) => a - b);
  const checked = () => values.filter((v) => v === true).length;
  const sum = () => numbers.reduce((a, b) => a + b, 0);
  switch (name as SummaryName) {
    case "Count":
      return values.length;
    case "Filled":
      return filled.length;
    case "Empty":
      return values.length - filled.length;
    case "Unique":
      return new Set(filled.map((v) => JSON.stringify(v))).size;
    case "Sum":
      return sum();
    case "Average":
      return numbers.length ? sum() / numbers.length : null;
    case "Median": {
      if (!sorted.length) return null;
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    }
    case "Min":
      return sorted[0] ?? null;
    case "Max":
      return sorted.at(-1) ?? null;
    case "Range":
      return sorted.length ? sorted.at(-1)! - sorted[0]! : null;
    case "Checked":
      return checked();
    case "Unchecked":
      return values.length - checked();
    case "PercentChecked":
      return values.length ? checked() / values.length : null;
    case "Earliest":
    case "Latest": {
      const dates = filled
        .map((v) => (type === "date" ? dateStart(v) : String(v)))
        .filter((d): d is string => Boolean(d))
        .sort();
      return (name === "Earliest" ? dates[0] : dates.at(-1)) ?? null;
    }
    default:
      return undefined;
  }
}

const DATES: ReadonlySet<string> = new Set(["date", "createdTime", "updatedTime"]);

// The summaries a view engine computes: every summary of a stored property or document column.
// Formulas and rollups need evaluating per page, and earliest/latest only compare as text in
// date columns; those stay with whoever reads the rows.
export function engineSummarizes(name: string, type: PropertyType): boolean {
  if (!(SUMMARY_NAMES as readonly string[]).includes(name)) return false;
  if (type === "formula" || type === "rollup") return false;
  if (name === "Earliest" || name === "Latest") return DATES.has(type);
  return true;
}
