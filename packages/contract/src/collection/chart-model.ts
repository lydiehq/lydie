// What a chart view draws, from a view's result: pure, so it is tested without a DOM.
//
// Bar, line and donut have one mark per group of the view's grouping; a heatmap has one cell per
// day of a date property (the view grouped by that property, by day); a number is one figure over
// every page. Counts come from the groups (exact for any number of pages); the other measures are
// the view's summaries per group (`measureSummary`), computed by the backend, or from the rows
// when it leaves them out.
import { formatsNumbers } from "../database/index.ts";
import type {
  ChartKind,
  ChartMeasure,
  ChartSettings,
  Color,
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupBy,
  SummaryName,
  ViewGroup,
  ViewRow,
} from "../database/index.ts";
import { addDays, weekStart } from "./calendar-model.ts";
import { formatNumber, numberConfig, rowValue } from "./values.ts";
import type { ViewParams, ViewWindowState } from "./window.ts";

// A heatmap without a number of weeks shows as many as fit, up to a year.
export const MAX_WEEKS = 53;

export type ChartPoint = {
  key: string | null;
  label: string;
  value: number;
  color: Color | null;
};

export type HeatCell = { day: string; value: number; level: 0 | 1 | 2 | 3 | 4; future: boolean };

export type Heatmap = {
  // Columns of seven days, Monday first; the last column holds today.
  weeks: HeatCell[][];
  total: number;
  activeDays: number;
  // Days in a row up to today (or up to yesterday, while today is still empty).
  currentStreak: number;
  longestStreak: number;
  // The first day of each month that starts in a column: its column and short name.
  months: { column: number; label: string }[];
};

export function chartKind(settings: ChartSettings | undefined): ChartKind {
  return settings?.kind ?? "bar";
}

export function chartMeasure(settings: ChartSettings | undefined): ChartMeasure {
  return settings?.measure ?? "count";
}

const NUMERIC = new Set(["number", "formula", "rollup"]);

// Properties a measure can read: numbers (and computed values that may be numbers) for sum,
// average, min and max; checkboxes for checked.
export function measureCandidates(
  properties: readonly DatabaseProperty[],
  measure: ChartMeasure,
): DatabaseProperty[] {
  if (measure === "count") return [];
  if (measure === "checked") return properties.filter((p) => p.type === "checkbox");
  return properties.filter((p) => NUMERIC.has(p.type));
}

// The property a chart measures: the one it names when that still fits, else the first that does.
export function measureProperty(
  properties: readonly DatabaseProperty[],
  settings: ChartSettings | undefined,
): DatabaseProperty | undefined {
  const candidates = measureCandidates(properties, chartMeasure(settings));
  return candidates.find((p) => p.id === settings?.measurePropertyId) ?? candidates[0];
}

export function heatmapDateProperty(
  properties: readonly DatabaseProperty[],
  settings: ChartSettings | undefined,
): DatabaseProperty | undefined {
  const dates = properties.filter(
    (p) => p.type === "date" || p.type === "createdTime" || p.type === "updatedTime",
  );
  return dates.find((p) => p.id === settings?.datePropertyId) ?? dates[0];
}

// The summary that computes a measure over a group's pages, as `measureRows` does.
export function measureSummary(measure: ChartMeasure): SummaryName | null {
  switch (measure) {
    case "count":
      return null;
    case "sum":
      return "Sum";
    case "average":
      return "Average";
    case "min":
      return "Min";
    case "max":
      return "Max";
    case "checked":
      return "Checked";
  }
}

// A measure the backend computed for a group: undefined when it did not.
export function groupMeasure(group: ViewGroup, property: DatabaseProperty | undefined) {
  const value = property ? group.summaries?.[property.id] : undefined;
  return typeof value === "number" || value === null ? value : undefined;
}

// A measure over some pages. Null when nothing could be measured (no numbers, no property).
export function measureRows(
  rows: readonly ViewRow[],
  measure: ChartMeasure,
  property: DatabaseProperty | undefined,
): number | null {
  if (measure === "count") return rows.length;
  if (!property) return null;
  if (measure === "checked") return rows.filter((r) => rowValue(property, r) === true).length;
  const numbers: number[] = [];
  for (const row of rows) {
    const v = rowValue(property, row);
    if (typeof v === "number" && Number.isFinite(v)) numbers.push(v);
  }
  if (numbers.length === 0) return measure === "sum" ? 0 : null;
  switch (measure) {
    case "sum":
      return numbers.reduce((a, b) => a + b, 0);
    case "average":
      return numbers.reduce((a, b) => a + b, 0) / numbers.length;
    case "min":
      return Math.min(...numbers);
    case "max":
      return Math.max(...numbers);
  }
}

export type ChartQuery = {
  kind: ChartKind;
  measure: ChartMeasure;
  measured: DatabaseProperty | undefined;
  dateProperty: DatabaseProperty | undefined;
  groupBy: GroupBy | null;
  groupProperty: DatabaseProperty | undefined;
  weeks: number;
  // Groups and summaries without a page: counts, and the measures a backend computes. Null when
  // only the pages will do.
  counted: ViewParams | null;
  // Every page the chart covers, for what `counted` leaves out. Null when counts are enough.
  pages: ViewParams | null;
};

// What a chart asks its view for: the view's own grouping, by day of a date for a heatmap, none
// for a number. `params`: the view's query without a window.
export function chartQuery(
  { properties }: DatabaseDefinition,
  view: DatabaseView,
  params: ViewParams,
  today: string,
): ChartQuery {
  const settings = view.config.layout.chart;
  const kind = chartKind(settings);
  const measure = chartMeasure(settings);
  const measured = measureProperty(properties, settings);
  const dateProperty = kind === "heatmap" ? heatmapDateProperty(properties, settings) : undefined;
  const weeks = settings?.weeks ?? MAX_WEEKS;
  let groupBy = kind === "number" ? null : view.config.groupBy;
  if (kind === "heatmap")
    groupBy = dateProperty
      ? { propertyId: dateProperty.id, direction: "asc", dateBucket: "day" }
      : null;
  const groupProperty = properties.find((p) => p.id === groupBy?.propertyId);
  const chart = { kind, measure, measured, dateProperty, groupBy, groupProperty, weeks };
  if (kind === "heatmap" && !dateProperty) return { ...chart, counted: null, pages: null };

  const config = { ...params.view?.config, groupBy, subGroupBy: null };
  const query: ViewParams = { ...params, view: { ...params.view, config } };
  const window = { offset: 0, limit: 0 };
  // The pages carry the titles of a relation's groups.
  const titles = groupProperty?.type === "relation";
  if (measure === "count" && !titles)
    return { ...chart, counted: { ...query, window }, pages: null };
  const summary = measureSummary(measure);
  const range = dateProperty && {
    propertyId: dateProperty.id,
    start: heatmapStart(today, weeks),
    end: addDays(today, 1),
  };
  return {
    ...chart,
    counted:
      measured && summary && !titles
        ? {
            ...query,
            view: { ...query.view, config: { ...config, summaries: { [measured.id]: summary } } },
            aggregates: true,
            window,
          }
        : null,
    pages: { ...query, ...(range ? { window: { range } } : {}) },
  };
}

// Where a chart's figures come from, given what `counted` answered; "pending" while it still
// answers the measure before this one.
export function chartSource(
  { counted, pages, measured }: ChartQuery,
  result: Pick<ViewWindowState, "answers" | "groups" | "summaries">,
): "counted" | "pages" | "pending" {
  if (!pages) return "counted";
  if (!counted || !measured) return "pages";
  const { id } = measured;
  const asked = counted.view?.config?.summaries?.[id];
  if (result.answers?.view?.config?.summaries?.[id] !== asked) return "pending";
  const computed =
    result.summaries?.[id] !== undefined &&
    result.groups.every((g) => g.subKey !== null || groupMeasure(g, measured) !== undefined);
  return computed ? "counted" : "pages";
}

export function measureCaption(
  measure: ChartMeasure,
  property: DatabaseProperty | undefined,
): string {
  if (measure === "count" || !property) return "Pages";
  if (measure === "checked") return property.name;
  const word = { sum: "Total", average: "Average", min: "Lowest", max: "Highest" }[measure];
  return `${word} ${property.name.toLowerCase()}`;
}

// A figure in the measured property's own format, else short.
export function measureText(value: number, property: DatabaseProperty | undefined): string {
  const config = property && formatsNumbers(property.type) ? numberConfig(property) : null;
  if (config?.numberFormat && config.numberFormat !== "number") return formatNumber(value, config);
  return compactNumber(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Bucket = NonNullable<GroupBy["dateBucket"]>;

// The bucket after `key` (keys as the runtime writes them: YYYY-MM-DD, the week's Monday, YYYY-MM,
// YYYY).
export function nextBucket(key: string, bucket: Bucket): string {
  switch (bucket) {
    case "day":
      return addDays(key, 1);
    case "week":
      return addDays(key, 7);
    case "year":
      return String(Number(key) + 1);
    default: {
      const [y, m] = key.split("-").map(Number) as [number, number];
      return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    }
  }
}

export function bucketLabel(key: string, bucket: Bucket, spansYears: boolean): string {
  if (bucket === "year") return key;
  const year = key.slice(0, 4);
  const month = MONTHS[Number(key.slice(5, 7)) - 1] ?? key;
  if (bucket === "month") return spansYears ? `${month} ${year.slice(2)}` : month;
  return `${month} ${Number(key.slice(8, 10))}`;
}

export type SeriesInput = {
  groups: readonly ViewGroup[];
  rows: readonly ViewRow[];
  groupProperty: DatabaseProperty | undefined;
  groupBy: GroupBy | null;
  measure: ChartMeasure;
  measureProperty: DatabaseProperty | undefined;
  // Each group's measure as the backend computed it, instead of measuring `rows`.
  computed?: boolean;
  // The line fills the buckets between the first and the last date with zeros.
  fillDates: boolean;
  cumulative: boolean;
};

const DATE_TYPES = new Set(["date", "createdTime", "updatedTime"]);

export function isDateGrouping(property: DatabaseProperty | undefined): boolean {
  return !!property && DATE_TYPES.has(property.type);
}

// One point per group, in the view's group order. Dates leave out "no date"; relation groups are
// named by the titles the rows carry.
export function series(input: SeriesInput): ChartPoint[] {
  const { groupProperty: gp, groupBy, measure } = input;
  const dates = isDateGrouping(gp);
  const bucket: Bucket = groupBy?.dateBucket ?? "month";
  const titles = new Map<string, string>();
  if (gp?.type === "relation") {
    for (const row of input.rows) {
      const related = row.computed[gp.id];
      if (Array.isArray(related))
        for (const r of related as { id: string; title: string }[]) titles.set(r.id, r.title);
    }
  }
  const byGroup = new Map<string | null, ViewRow[]>();
  for (const row of input.rows) {
    const list = byGroup.get(row.group);
    if (list) list.push(row);
    else byGroup.set(row.group, [row]);
  }
  const valueOf = (group: ViewGroup) =>
    measure === "count"
      ? group.count
      : ((input.computed
          ? groupMeasure(group, input.measureProperty)
          : measureRows(byGroup.get(group.key) ?? [], measure, input.measureProperty)) ?? 0);

  let groups = input.groups.filter((g) => g.subKey === null);
  if (dates) groups = groups.filter((g) => g.key !== null);
  const keys = groups.map((g) => g.key ?? "");
  const spansYears = dates && new Set(keys.map((k) => k.slice(0, 4))).size > 1;
  const colorOf = (key: string | null): Color | null => {
    if (!gp || key === null) return null;
    if (gp.type === "checkbox") return key === "true" ? "green" : "gray";
    return gp.config.options?.find((o) => o.name === key)?.color ?? null;
  };
  const labelOf = (key: string | null): string => {
    if (key === null) return gp ? `No ${gp.name}` : "All";
    if (dates) return bucketLabel(key, bucket, spansYears);
    if (gp?.type === "checkbox") return key === "true" ? gp.name : `Not ${gp.name.toLowerCase()}`;
    return titles.get(key) ?? key;
  };

  let points: ChartPoint[] = groups.map((g) => ({
    key: g.key,
    label: labelOf(g.key),
    value: valueOf(g),
    color: colorOf(g.key),
  }));
  if (!gp) points = [{ key: null, label: "All", value: measureAll(input), color: null }];

  if (dates && input.fillDates && points.length > 1) {
    // Groups come in order, ascending or descending; fill from the earliest to the latest.
    const sorted = [...points].sort((a, b) => (a.key! < b.key! ? -1 : 1));
    const known = new Map(sorted.map((p) => [p.key!, p]));
    const filled: ChartPoint[] = [];
    const last = sorted.at(-1)!.key!;
    // At most ten years of days: a date typed with a wrong year must not draw 100,000 points.
    for (let k = sorted[0]!.key!; k <= last && filled.length < 3660; k = nextBucket(k, bucket)) {
      filled.push(
        known.get(k) ?? {
          key: k,
          label: bucketLabel(k, bucket, spansYears),
          value: 0,
          color: null,
        },
      );
    }
    points = groupBy?.direction === "desc" ? filled.reverse() : filled;
  }
  if (input.cumulative) {
    let running = 0;
    // A total grows with time, whichever way the dates are shown.
    const inTime = dates ? [...points].sort((a, b) => (a.key! < b.key! ? -1 : 1)) : points;
    const totals = new Map(inTime.map((p) => [p.key, (running += p.value)]));
    points = points.map((p) => ({ ...p, value: totals.get(p.key)! }));
  }
  return points;
}

function measureAll(input: SeriesInput): number {
  if (input.measure === "count") return input.groups.reduce((n, g) => n + g.count, 0);
  return measureRows(input.rows, input.measure, input.measureProperty) ?? 0;
}

// Neighbours in a donut must differ, so groups without a colour of their own (no options: dates,
// numbers, relations) take these in turn.
const CYCLE: Color[] = ["blue", "purple", "pink", "orange", "yellow", "green", "red", "brown"];

export function donutColors(points: readonly ChartPoint[], color: Color | undefined): Color[] {
  let turn = 0;
  return points.map((p) => {
    if (p.color && p.color !== "default") return p.color;
    return color ?? CYCLE[turn++ % CYCLE.length]!;
  });
}

// The first day a heatmap of `weeks` columns ending in today's week shows.
export function heatmapStart(today: string, weeks: number): string {
  return addDays(weekStart(today), -7 * (weeks - 1));
}

// Levels split the busiest day's value in four, so one big day does not wash the rest out: the
// cut points are quartiles of the days that have anything. With four values or fewer (a checkbox:
// done or not) each is its share of the largest, so a day that is done is a full square.
export function levels(values: readonly number[]): (v: number) => 0 | 1 | 2 | 3 | 4 {
  const active = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (active.length === 0) return () => 0;
  if (new Set(active).size <= 4) {
    const max = active.at(-1)!;
    return (v) => (v <= 0 ? 0 : (Math.max(1, Math.ceil((v / max) * 4)) as 1 | 2 | 3 | 4));
  }
  const q = (f: number) => active[Math.min(active.length - 1, Math.floor(f * active.length))]!;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  return (v) => {
    if (v <= 0) return 0;
    if (v <= cuts[0]!) return 1;
    if (v <= cuts[1]!) return 2;
    if (v <= cuts[2]!) return 3;
    return 4;
  };
}

export function heatmap(
  values: ReadonlyMap<string, number>,
  today: string,
  weeks: number,
): Heatmap {
  const start = heatmapStart(today, weeks);
  const days: string[] = [];
  for (let i = 0; i < weeks * 7; i++) days.push(addDays(start, i));
  const shown = days.filter((d) => d <= today).map((d) => values.get(d) ?? 0);
  const level = levels(shown);
  const columns: HeatCell[][] = [];
  const months: Heatmap["months"] = [];
  days.forEach((day, i) => {
    const column = Math.floor(i / 7);
    const future = day > today;
    const value = future ? 0 : (values.get(day) ?? 0);
    (columns[column] ??= []).push({ day, value, level: level(value), future });
    if (day.slice(8, 10) === "01" || i === 0) {
      // The first column only names its month when that month has more than a week left in view,
      // or the label would sit on top of the next one.
      if (i > 0 || Number(day.slice(8, 10)) <= 21)
        months.push({ column, label: MONTHS[Number(day.slice(5, 7)) - 1]! });
    }
  });
  const merged = months.filter((m, i) => i === 0 || m.column - months[i - 1]!.column >= 3);

  let total = 0;
  let activeDays = 0;
  let longest = 0;
  let run = 0;
  for (const day of days) {
    if (day > today) break;
    const v = values.get(day) ?? 0;
    total += v;
    if (v > 0) {
      activeDays++;
      run++;
      longest = Math.max(longest, run);
    } else run = 0;
  }
  // Today still empty does not break the streak yet.
  let current = 0;
  let day = (values.get(today) ?? 0) > 0 ? today : addDays(today, -1);
  while ((values.get(day) ?? 0) > 0) {
    current++;
    day = addDays(day, -1);
  }
  return {
    weeks: columns,
    total,
    activeDays,
    currentStreak: current,
    longestStreak: longest,
    months: merged,
  };
}

// Day → value from a view grouped by day: counts from the groups, other measures from the groups'
// computed measures or from the rows.
export function dayValues(
  groups: readonly ViewGroup[],
  rows: readonly ViewRow[],
  measure: ChartMeasure,
  property: DatabaseProperty | undefined,
  computed = false,
): Map<string, number> {
  const out = new Map<string, number>();
  if (measure === "count" || computed) {
    for (const g of groups) {
      if (g.key === null || g.subKey !== null) continue;
      out.set(g.key, measure === "count" ? g.count : (groupMeasure(g, property) ?? 0));
    }
    return out;
  }
  const byDay = new Map<string, ViewRow[]>();
  for (const row of rows) {
    if (row.group === null) continue;
    const list = byDay.get(row.group);
    if (list) list.push(row);
    else byDay.set(row.group, [row]);
  }
  for (const [day, list] of byDay) out.set(day, measureRows(list, measure, property) ?? 0);
  return out;
}

// A "nice" top for an axis and its ticks: 1, 2 or 5 times a power of ten.
export function niceScale(max: number, ticks = 4): { top: number; step: number } {
  if (!(max > 0)) return { top: 1, step: 1 };
  const rough = max / ticks;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power;
  return { top: Math.ceil(max / step) * step, step };
}

// The range an axis covers. Counts and sums start at zero; averages, lows and highs (hours of sleep,
// a grade) would draw a flat line from zero, so their axis hugs the values with a step of room.
export function axisRange(
  values: readonly number[],
  fromZero: boolean,
): { bottom: number; top: number; step: number } {
  const max = Math.max(...values, 0);
  if (fromZero || values.length === 0) return { bottom: 0, ...niceScale(max) };
  const min = Math.min(...values);
  const { step } = niceScale(Math.max(max - min, Math.abs(max) / 10, 1e-9), 3);
  const bottom = Math.max(0, Math.floor(min / step) * step - step);
  const top = Math.ceil(max / step) * step + (max % step === 0 ? step : 0);
  return { bottom, top, step };
}

// Labels for an axis whose top is `top`: thousands as k once the axis reaches 10,000, so the ticks
// read alike (5k, 10k, 15k, not 5,000, 10k).
export function axisLabel(value: number, top: number): string {
  if (top >= 1e4 && top < 1e6 && value !== 0) return `${trim(value / 1e3)}k`;
  return compactNumber(value);
}

// Short numbers for axes and figures: 1,234 · 12.5k · 3.4M; decimals only below 10.
export function compactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e6) return `${trim(value / 1e6)}M`;
  if (abs >= 1e4) return `${trim(value / 1e3)}k`;
  if (abs >= 10 || Number.isInteger(value)) return Math.round(value).toLocaleString("en-US");
  return trim(value);
}

function trim(n: number): string {
  return n.toFixed(1).replace(/\.0$/, "");
}
