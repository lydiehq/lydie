// A chart view on the phone: the figures to draw, live.
import type { ChartSettings, Color } from "@lydie/contract";
import {
  chartSource,
  compactNumber,
  dayValues,
  donutColors,
  isDateGrouping,
  measureCaption,
  measureRows,
  measureText,
  series,
  toWindow,
} from "@lydie/contract/collection";
import type {
  ChartQuery,
  Heatmap,
  ViewItem,
  ViewParams,
  ViewWindowState,
} from "@lydie/contract/collection";

import type { LiveCache, LiveEntry } from "./live-cache";

export type ChartMark = {
  key: string | null;
  label: string;
  value: number;
  text: string;
  color: Color;
};

export type Chart =
  | { kind: "hint"; text: string }
  | {
      kind: "number";
      text: string;
      caption: string;
      // `share`: how far along, 0 to 1.
      goal: { text: string; share: number } | null;
    }
  // Groups with a name each, one under another.
  | { kind: "bars"; marks: ChartMark[] }
  // Dates, side by side.
  | { kind: "columns"; marks: ChartMark[] }
  | { kind: "line"; marks: ChartMark[]; color: Color; fromZero: boolean }
  | { kind: "donut"; marks: ChartMark[]; total: string }
  | {
      kind: "heatmap";
      values: Map<string, number>;
      today: string;
      weeks: number;
      color: Color;
      unit: string;
    };

export type ChartRequest = {
  query: ChartQuery;
  settings: ChartSettings | undefined;
  today: string;
};

type Figures = Pick<ViewWindowState, "rows" | "groups" | "total" | "summaries">;

const hint = (text: string): Chart => ({ kind: "hint", text });

// `computed`: the measures are in the summaries; else they are taken from the rows.
export function drawChart(
  { query, settings, today }: ChartRequest,
  { rows, groups, total, summaries }: Figures,
  computed: boolean,
): Chart {
  const { kind, measure, measured, dateProperty, groupBy, groupProperty, weeks } = query;
  const format = (value: number) => measureText(value, measure === "count" ? undefined : measured);
  const caption = measureCaption(measure, measured);
  if (kind === "number") {
    const summary = measured && computed ? summaries?.[measured.id] : null;
    const value =
      measure === "count"
        ? total
        : computed
          ? typeof summary === "number"
            ? summary
            : null
          : measureRows(rows, measure, measured);
    const goal = settings?.goal;
    return {
      kind,
      text: value === null ? "–" : format(value),
      caption,
      goal:
        goal && value !== null
          ? { text: format(goal), share: Math.max(0, Math.min(1, value / goal)) }
          : null,
    };
  }
  if (kind === "heatmap") {
    if (!dateProperty) return hint("A heatmap needs a date property to place pages by");
    return {
      kind,
      values: dayValues(groups, rows, measure, measured, computed),
      today,
      weeks,
      color: settings?.color ?? "green",
      unit: measure === "count" ? "pages" : caption.toLowerCase(),
    };
  }
  if (!groupProperty) return hint("This chart has nothing to split its pages by");
  const points = series({
    groups,
    rows,
    groupProperty,
    groupBy,
    measure,
    measureProperty: measured,
    computed,
    fillDates: kind === "line",
    cumulative: kind === "line" && settings?.cumulative === true,
  });
  if (points.length === 0) return hint("No pages to draw yet");
  const mark = (colorOf: (index: number) => Color) =>
    points.map(({ key, label, value }, i) => ({
      key,
      label,
      value,
      text: format(value),
      color: colorOf(i),
    }));
  if (kind === "donut") {
    const colors = donutColors(points, settings?.color);
    return {
      kind,
      marks: mark((i) => colors[i]!),
      total: format(points.reduce((sum, point) => sum + Math.max(0, point.value), 0)),
    };
  }
  if (kind === "line") {
    const color = settings?.color ?? "blue";
    // From zero, averages, lows and highs would draw as a flat line.
    const fromZero = measure === "count" || measure === "sum" || measure === "checked";
    return { kind, marks: mark(() => color), color, fromZero };
  }
  return {
    kind: isDateGrouping(groupProperty) ? "columns" : "bars",
    marks: mark((i) => settings?.color ?? points[i]!.color ?? "blue"),
  };
}

export type ChartState = { chart: Chart | null; error: Error | undefined };

export type ChartReader = {
  getSnapshot: () => ChartState;
  subscribe: (listener: () => void) => () => void;
  // Another chart, search or day: what is drawn stays until the answer is here.
  ask: (request: ChartRequest) => void;
};

// The most one query returns.
const PAGE = 1000;

export function createChartReader(live: Pick<LiveCache, "view">): ChartReader {
  const listeners = new Set<() => void>();
  let request: ChartRequest | null = null;
  let asked = "";
  let state: ChartState = { chart: null, error: undefined };
  const held = new Map<string, { entry: LiveEntry<ViewItem>; off: () => void }>();

  // `used` gathers the windows this answer needs; `keep` lets go of the others.
  const read = (params: ViewParams, used: Set<string>): ViewWindowState => {
    const key = JSON.stringify(params);
    used.add(key);
    let reading = held.get(key);
    if (!reading) {
      const entry = live.view(params);
      reading = { entry, off: entry.subscribe(update) };
      held.set(key, reading);
    }
    return toWindow(reading.entry.getSnapshot(), params);
  };
  const keep = (used: ReadonlySet<string>) => {
    for (const [key, { off }] of held) {
      if (used.has(key)) continue;
      held.delete(key);
      off();
    }
  };

  const next = (used: Set<string>): ChartState => {
    if (!request) return state;
    const { counted, pages } = request.query;
    const none = { rows: [], groups: [], total: 0, summaries: null };
    const first: ViewParams | null =
      counted ?? (pages && { ...pages, window: { ...pages.window, offset: 0, limit: 0 } });
    if (!first) return { chart: drawChart(request, none, false), error: undefined };
    const shape = read(first, used);
    if (shape.error) return { ...state, error: shape.error };
    if (shape.isLoading) return state;
    if (!pages || chartSource(request.query, shape) === "counted")
      return { chart: drawChart(request, shape, pages !== null), error: undefined };
    const parts = Array.from({ length: Math.ceil(shape.total / PAGE) }, (_, i) =>
      read({ ...pages, window: { ...pages.window, offset: i * PAGE, limit: PAGE } }, used),
    );
    const error = parts.find((part) => part.error)?.error;
    if (error) return { ...state, error };
    if (parts.some((part) => part.isLoading)) return state;
    const rows = parts.flatMap((part) => part.rows);
    return { chart: drawChart(request, { ...shape, rows }, false), error: undefined };
  };

  function update() {
    const used = new Set<string>();
    const now = next(used);
    keep(used);
    if (now === state) return;
    state = now;
    for (const listener of [...listeners]) listener();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) update();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) keep(new Set());
      };
    },
    ask(wanted) {
      const key = JSON.stringify(wanted);
      if (key === asked) return;
      asked = key;
      request = wanted;
      if (listeners.size > 0) update();
    },
  };
}

// A line's points where there are more than can be told apart: of each stretch its lowest and
// highest, so a peak is never left out.
export function thinned<T extends { value: number }>(points: readonly T[], most: number): T[] {
  if (points.length <= most) return [...points];
  const stretch = Math.ceil((points.length - 2) / Math.max(1, Math.floor((most - 2) / 2)));
  const kept = [points[0]!];
  for (let start = 1; start < points.length - 1; start += stretch) {
    const end = Math.min(points.length - 1, start + stretch);
    let low = start;
    let high = start;
    for (let i = start; i < end; i++) {
      if (points[i]!.value < points[low]!.value) low = i;
      if (points[i]!.value > points[high]!.value) high = i;
    }
    for (const i of new Set([Math.min(low, high), Math.max(low, high)])) kept.push(points[i]!);
  }
  return [...kept, points.at(-1)!];
}

// Which value each of a ring's `count` marks stands for; null all round when there is nothing.
export function ringTicks(values: readonly number[], count: number): (number | null)[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  let index = 0;
  let end = values[0] ?? 0;
  return Array.from({ length: count }, (_, i) => {
    if (total <= 0) return null;
    const at = ((i + 0.5) / count) * total;
    while (at > end && index < values.length - 1) end += values[++index]!;
    return index;
  });
}

const SPOKEN = 12;

// A drawing in words. A long one is told by its ends and its extremes.
export function spokenMarks(marks: readonly ChartMark[]): string {
  const say = (mark: ChartMark) => `${mark.label}: ${mark.text}`;
  if (marks.length <= SPOKEN) return marks.map(say).join(", ");
  const by = (better: (a: number, b: number) => boolean) =>
    marks.reduce((best, mark) => (better(mark.value, best.value) ? mark : best));
  return [
    `${marks.length} points`,
    `first ${say(marks[0]!)}`,
    `lowest ${say(by((a, b) => a < b))}`,
    `highest ${say(by((a, b) => a > b))}`,
    `last ${say(marks.at(-1)!)}`,
  ].join(", ");
}

export function spokenHeatmap(map: Heatmap, unit: string): string {
  return [
    `${compactNumber(map.total)} ${unit}`,
    `days with any: ${map.activeDays}`,
    `current streak ${map.currentStreak}`,
    `longest streak ${map.longestStreak}`,
  ].join(", ");
}
