/* oxlint-disable jsx-a11y/prefer-tag-over-role -- the charts are SVG drawings, named with role="img" */
// A chart view: the view's pages drawn as bars, a line, a donut, one number or a heatmap of days
// (`chart-model.ts` decides what to draw; this file only draws it, in SVG by hand). It reads the
// view like the others do (saved view, personal changes, search) and asks for the grouping the
// chart needs: the view's own, by day of a date property for a heatmap, none for a number.
import {
  formatNumber,
  formatsNumbers,
  numberConfig,
  todayIso,
  useDatabaseView,
  useViewRows,
} from "@lydie/plugin-api/databases";
import type {
  ChartSettings,
  Color,
  DatabaseProperty,
  DatabaseViewParams,
  GroupBy,
} from "@lydie/plugin-api/databases";
import { EmptyState, Skeleton } from "@lydie/plugin-api/ui";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useViewContext } from "../context.tsx";
import {
  addDays,
  axisLabel,
  axisRange,
  chartKind,
  chartMeasure,
  compactNumber,
  dayValues,
  groupMeasure,
  heatmap,
  heatmapDateProperty,
  heatmapStart,
  isDateGrouping,
  MAX_WEEKS,
  measureProperty,
  measureRows,
  measureSummary,
  series,
} from "./chart-model.ts";
import type { ChartPoint } from "./chart-model.ts";

// Literal class names, so Tailwind finds them. Marks draw in `currentColor`.
const TEXT: Record<Color, string> = {
  default: "text-gray-400",
  gray: "text-gray-500",
  brown: "text-amber-700",
  orange: "text-orange-500",
  yellow: "text-yellow-400",
  green: "text-green-500",
  blue: "text-blue-500",
  purple: "text-purple-500",
  pink: "text-pink-500",
  red: "text-red-500",
};
// Groups without a colour of their own (no options: dates, numbers, relations) take these in turn
// in a donut, where neighbours must differ.
const CYCLE: Color[] = ["blue", "purple", "pink", "orange", "yellow", "green", "red", "brown"];

export type ChartSize = "page" | "card";

type Props = { size?: ChartSize };

export function ChartView({ size = "page" }: Props) {
  const { definition, view, params } = useViewContext();
  const settings = view.config.layout.chart;
  const kind = chartKind(settings);
  const measure = chartMeasure(settings);
  const properties = definition.properties;
  const measured = measureProperty(properties, settings);
  const dateProperty = kind === "heatmap" ? heatmapDateProperty(properties, settings) : undefined;
  const weeks = settings?.weeks ?? MAX_WEEKS;
  const today = todayIso();

  const groupBy: GroupBy | null =
    kind === "number"
      ? null
      : kind === "heatmap"
        ? dateProperty
          ? { propertyId: dateProperty.id, direction: "asc", dateBucket: "day" }
          : null
        : view.config.groupBy;
  const groupProperty = properties.find((p) => p.id === groupBy?.propertyId);
  // Counts come from the groups, other measures from the view's summaries (whole, or per group)
  // when the backend computes them; else, and for relation titles, from the pages.
  const summary = measured ? measureSummary(measure) : null;
  const titles = groupProperty?.type === "relation";
  const needsRows = measure !== "count" || titles;
  const query: DatabaseViewParams = {
    ...params,
    view: {
      ...params.view,
      config: { ...params.view?.config, groupBy, subGroupBy: null },
    },
    ...(kind === "heatmap" && dateProperty && needsRows
      ? {
          window: {
            range: {
              propertyId: dateProperty.id,
              start: heatmapStart(today, weeks),
              end: addDays(today, 1),
            },
          },
        }
      : {}),
  };
  const drawable = kind !== "heatmap" || dateProperty !== undefined;
  const aggregated = needsRows && !titles && summary !== null && measured !== undefined;
  const counted = useDatabaseView(
    drawable && (!needsRows || aggregated)
      ? {
          ...query,
          ...(aggregated
            ? {
                view: {
                  ...query.view,
                  config: { ...query.view?.config, summaries: { [measured.id]: summary } },
                },
                aggregates: true,
              }
            : {}),
          window: { offset: 0, limit: 0 },
        }
      : null,
  );
  // While another measure loads, the result still answers the one before it.
  const pending = aggregated && counted.answers?.view?.config?.summaries?.[measured.id] !== summary;
  const computed =
    aggregated &&
    !pending &&
    counted.summaries?.[measured.id] !== undefined &&
    counted.groups.every((g) => g.subKey !== null || groupMeasure(g, measured) !== undefined);
  const every = useViewRows(drawable && needsRows && !computed && !pending ? query : null);
  const result = needsRows && !computed ? every : counted;
  const { ref, width } = useWidth();
  const height = size === "card" ? 200 : 320;

  let body: ReactNode;
  if (kind === "heatmap" && !dateProperty) {
    body = <Hint text="A heatmap places pages by a date. Add a date property to draw one." />;
  } else if (result.isLoading) {
    body = (
      <div style={{ height: kind === "number" ? 96 : height }}>
        <Skeleton className="size-full rounded-lg" />
      </div>
    );
  } else if (kind === "number") {
    const value =
      measure === "count"
        ? result.total
        : computed
          ? (counted.summaries?.[measured!.id] as number | null)
          : measureRows(result.rows, measure, measured);
    body = (
      <NumberFigure
        value={value}
        property={measured}
        goal={settings?.goal}
        caption={measureCaption(settings, measured)}
        size={size}
      />
    );
  } else if (kind === "heatmap") {
    body = (
      <HeatmapGrid
        values={dayValues(result.groups, result.rows, measure, measured, computed)}
        today={today}
        weeks={weeks}
        width={width}
        color={settings?.color ?? "green"}
        unit={measure === "count" ? "pages" : measureCaption(settings, measured).toLowerCase()}
      />
    );
  } else if (!groupProperty) {
    body = <Hint text="Choose what to split the pages by: Display → Group by." />;
  } else {
    const points = series({
      groups: result.groups,
      rows: result.rows,
      groupProperty,
      groupBy,
      measure,
      measureProperty: measured,
      computed,
      fillDates: kind === "line",
      cumulative: kind === "line" && settings?.cumulative === true,
    });
    const format = (v: number) => formatValue(v, measure === "count" ? undefined : measured);
    body =
      points.length === 0 ? (
        <Hint text="No pages to draw yet." />
      ) : kind === "donut" ? (
        <Donut points={points} format={format} size={size} color={settings?.color} />
      ) : kind === "line" ? (
        <LineChart
          points={points}
          width={width}
          height={height}
          format={format}
          color={settings?.color ?? "blue"}
          fromZero={measure === "count" || measure === "sum" || measure === "checked"}
        />
      ) : isDateGrouping(groupProperty) ? (
        <Columns
          points={points}
          width={width}
          height={height}
          format={format}
          color={settings?.color}
        />
      ) : (
        <Bars points={points} format={format} color={settings?.color} />
      );
  }

  return (
    <div
      ref={ref}
      className={`w-full min-w-0 ${size === "page" ? "pt-4 pb-8" : ""}`}
      data-testid="chart-view"
      data-chart-kind={kind}
    >
      {body}
    </div>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function Hint({ text }: { text: string }) {
  return <EmptyState title={text} className="py-10" />;
}

function measureCaption(settings: ChartSettings | undefined, p: DatabaseProperty | undefined) {
  const measure = chartMeasure(settings);
  if (measure === "count" || !p) return "Pages";
  if (measure === "checked") return p.name;
  const word = { sum: "Total", average: "Average", min: "Lowest", max: "Highest" }[measure];
  return `${word} ${p.name.toLowerCase()}`;
}

function formatValue(value: number, p: DatabaseProperty | undefined): string {
  const config = p && formatsNumbers(p.type) ? numberConfig(p) : null;
  if (config?.numberFormat && config.numberFormat !== "number") return formatNumber(value, config);
  return compactNumber(value);
}

// ---- Number

function NumberFigure({
  value,
  property,
  goal,
  caption,
  size,
}: {
  value: number | null;
  property: DatabaseProperty | undefined;
  goal: number | undefined;
  caption: string;
  size: ChartSize;
}) {
  const text = value === null ? "–" : formatValue(value, property);
  const share = goal && value !== null ? Math.max(0, Math.min(1, value / goal)) : null;
  const goalText = goal === undefined ? "" : formatValue(goal, property);
  // "31 / 40" reads at a glance; "€143,600 / €150,000" does not fit a card, so the goal moves
  // under the bar.
  const inline = goalText !== "" && text.length + goalText.length <= 9;
  return (
    <div className={`flex flex-col gap-3 ${size === "page" ? "max-w-md py-6" : ""}`}>
      <div className="flex items-baseline gap-2">
        <span
          className={`font-semibold tracking-tight text-gray-950 tabular-nums ${size === "page" ? "text-7xl" : "text-5xl"}`}
        >
          {text}
        </span>
        {inline && (
          <span className="text-lg font-medium text-gray-400 tabular-nums">/ {goalText}</span>
        )}
      </div>
      {share !== null ? (
        <div className="flex flex-col gap-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-gray-950/[0.06]">
            <div
              className="h-full rounded-full bg-green-500 transition-[width] duration-700 ease-out"
              style={{ width: `${share * 100}%` }}
            />
          </div>
          <span className="text-xs text-gray-500 tabular-nums">
            {Math.round(share * 100)}% of {inline ? "the goal" : goalText}
          </span>
        </div>
      ) : (
        <span className="text-sm text-gray-500">{caption}</span>
      )}
    </div>
  );
}

// ---- Bars (categories): one line each, the label, a bar in proportion, the value

function Bars({
  points,
  format,
  color,
}: {
  points: ChartPoint[];
  format: (v: number) => string;
  color: Color | undefined;
}) {
  const max = Math.max(...points.map((p) => p.value), 0);
  return (
    <ul className="flex flex-col gap-2" aria-label="Bar chart">
      {points.map((p, i) => (
        <li
          key={p.key ?? "∅"}
          className="grid grid-cols-[minmax(4rem,9rem)_1fr_auto] items-center gap-3 text-sm"
        >
          <span className="truncate text-gray-700" title={p.label}>
            {p.label}
          </span>
          <span className="h-5 overflow-hidden rounded-[5px] bg-gray-950/[0.035]">
            <span
              className={`animate-chart-grow block h-full origin-left rounded-[5px] bg-current ${TEXT[color ?? p.color ?? "blue"]}`}
              style={{
                width: `${max > 0 ? Math.max(1.5, (p.value / max) * 100) : 0}%`,
                animationDelay: `${i * 40}ms`,
              }}
            />
          </span>
          <span className="min-w-10 text-right font-medium text-gray-900 tabular-nums">
            {format(p.value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---- Columns (dates): vertical bars over an axis

const AXIS_W = 44;
const LABEL_H = 22;

function Columns({
  points,
  width,
  height,
  format,
  color,
}: {
  points: ChartPoint[];
  width: number;
  height: number;
  format: (v: number) => string;
  color: Color | undefined;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (width <= 0) return <div style={{ height }} />;
  const { top, step } = axisRange(
    points.map((p) => p.value),
    true,
  );
  const plotW = width - AXIS_W;
  const plotH = height - LABEL_H - 8;
  const slot = plotW / points.length;
  const barW = Math.max(2, Math.min(44, slot * 0.68));
  const every = Math.max(1, Math.ceil(points.length / Math.floor(plotW / 56)));
  const y = (v: number) => 8 + plotH - (v / top) * plotH;
  return (
    <svg width={width} height={height} role="img" aria-label="Column chart" className="block">
      <Grid bottom={0} top={top} step={step} y={y} width={width} />
      {points.map((p, i) => {
        const x = AXIS_W + i * slot + (slot - barW) / 2;
        const h = Math.max(p.value > 0 ? 2 : 0, y(0) - y(p.value));
        return (
          <g
            key={p.key ?? i}
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
          >
            <rect x={AXIS_W + i * slot} y={8} width={slot} height={plotH} fill="transparent" />
            <rect
              x={x}
              y={y(0) - h}
              width={barW}
              height={h}
              rx={Math.min(5, barW / 3)}
              className={`animate-chart-rise origin-bottom ${TEXT[color ?? p.color ?? "blue"]}`}
              style={{ animationDelay: `${i * 18}ms`, transformBox: "fill-box" }}
              fill="currentColor"
              opacity={hover === null || hover === i ? 1 : 0.45}
            />
            {i % every === 0 && (
              <text
                x={x + barW / 2}
                y={height - 6}
                textAnchor="middle"
                className="fill-gray-500 text-[11px]"
              >
                {p.label}
              </text>
            )}
            {hover === i && (
              <ValueTag
                x={x + barW / 2}
                y={y(0) - h - 6}
                text={`${p.label} · ${format(p.value)}`}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Grid({
  bottom,
  top,
  step,
  y,
  width,
}: {
  bottom: number;
  top: number;
  step: number;
  y: (v: number) => number;
  width: number;
}) {
  const ticks: number[] = [];
  // Counted in steps, not added up, so 0.1 + 0.2 does not print as 0.30000000000000004.
  for (let i = 0; bottom + i * step <= top + step / 2; i++)
    ticks.push(Math.round((bottom + i * step) * 1e6) / 1e6);
  return (
    <g aria-hidden>
      {ticks.map((v) => (
        <g key={v}>
          <line
            x1={AXIS_W}
            x2={width}
            y1={y(v)}
            y2={y(v)}
            className="stroke-gray-950/[0.07]"
            strokeDasharray={v === bottom ? undefined : "2 4"}
          />
          <text
            x={AXIS_W - 8}
            y={y(v) + 4}
            textAnchor="end"
            className="fill-gray-400 text-[11px] tabular-nums"
          >
            {axisLabel(v, top)}
          </text>
        </g>
      ))}
    </g>
  );
}

function ValueTag({ x, y, text }: { x: number; y: number; text: string }) {
  const w = text.length * 6.4 + 14;
  // Kept inside the drawing: above the mark when there is room, else beside it.
  const top = Math.max(0, y - 22);
  return (
    <g pointerEvents="none" transform={`translate(${x - w / 2} ${top})`}>
      <rect width={w} height={20} rx={6} className="fill-gray-900" />
      <text
        x={w / 2}
        y={14}
        textAnchor="middle"
        className="fill-white text-[11px] font-medium tabular-nums dark:fill-gray-950"
      >
        {text}
      </text>
    </g>
  );
}

// ---- Line: a smooth area over the dates

function LineChart({
  points,
  width,
  height,
  format,
  color,
  fromZero,
}: {
  points: ChartPoint[];
  width: number;
  height: number;
  format: (v: number) => string;
  color: Color;
  fromZero: boolean;
}) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  if (width <= 0) return <div style={{ height }} />;
  const { bottom, top, step } = axisRange(
    points.map((p) => p.value),
    fromZero,
  );
  const plotW = width - AXIS_W - 12;
  const plotH = height - LABEL_H - 8;
  const x = (i: number) =>
    AXIS_W + 6 + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => 8 + plotH - ((v - bottom) / (top - bottom)) * plotH;
  const xy = points.map((p, i) => [x(i), y(p.value)] as const);
  const line = smoothPath(xy);
  const area = `${line} L${x(points.length - 1)} ${y(bottom)} L${x(0)} ${y(bottom)} Z`;
  const every = Math.max(1, Math.ceil(points.length / Math.floor(plotW / 64)));
  const last = points.length - 1;
  const shown = hover ?? last;
  return (
    <svg
      width={width}
      height={height}
      role="img"
      aria-label="Line chart"
      className={`block ${TEXT[color]}`}
      onPointerMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const at = ((event.clientX - box.left - AXIS_W - 6) / plotW) * (points.length - 1);
        setHover(Math.max(0, Math.min(last, Math.round(at))));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.28} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </linearGradient>
      </defs>
      <Grid bottom={bottom} top={top} step={step} y={y} width={width} />
      <path d={area} fill={`url(#${id}-fill)`} className="animate-chart-fade" />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={2.25}
        strokeLinejoin="round"
        strokeLinecap="round"
        pathLength={1}
        className="animate-chart-draw"
      />
      {points.map((p, i) =>
        i % every === 0 ? (
          <text
            key={p.key ?? i}
            x={x(i)}
            y={height - 6}
            textAnchor="middle"
            className="fill-gray-500 text-[11px]"
          >
            {p.label}
          </text>
        ) : null,
      )}
      <line
        x1={x(shown)}
        x2={x(shown)}
        y1={8}
        y2={y(bottom)}
        className="stroke-gray-950/10"
        opacity={hover === null ? 0 : 1}
      />
      <circle cx={x(shown)} cy={y(points[shown]!.value)} r={7} fill="currentColor" opacity={0.18} />
      <circle
        cx={x(shown)}
        cy={y(points[shown]!.value)}
        r={3.5}
        fill="currentColor"
        className="stroke-surface"
        strokeWidth={2}
      />
      <ValueTag
        x={Math.min(
          Math.max(x(shown), AXIS_W + tagWidth(points[shown]!) / 2),
          width - tagWidth(points[shown]!) / 2 - 2,
        )}
        y={y(points[shown]!.value) - 8}
        text={`${points[shown]!.label} · ${format(points[shown]!.value)}`}
      />
    </svg>
  );
}

function tagWidth(p: ChartPoint): number {
  return `${p.label} · ${compactNumber(p.value)}`.length * 6.4 + 14;
}

// A curve through the points that never overshoots them (monotone cubic, Fritsch–Carlson).
function smoothPath(xy: readonly (readonly [number, number])[]): string {
  if (xy.length === 0) return "";
  if (xy.length < 3) return xy.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py}`).join(" ");
  const n = xy.length;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(xy[i + 1]![0] - xy[i]![0]);
    slope.push((xy[i + 1]![1] - xy[i]![1]) / dx[i]!);
  }
  const m: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]!;
    const b = slope[i]!;
    m.push(
      a * b <= 0
        ? 0
        : (3 * (dx[i - 1]! + dx[i]!)) /
            ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b),
    );
  }
  m.push(slope[n - 2]!);
  let d = `M${xy[0]![0]} ${xy[0]![1]}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = xy[i]!;
    const [x1, y1] = xy[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${x0 + h} ${y0 + m[i]! * h} ${x1 - h} ${y1 - m[i + 1]! * h} ${x1} ${y1}`;
  }
  return d;
}

// ---- Donut, with a legend

function Donut({
  points,
  format,
  size,
  color,
}: {
  points: ChartPoint[];
  format: (v: number) => string;
  size: ChartSize;
  color: Color | undefined;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const total = points.reduce((n, p) => n + Math.max(0, p.value), 0);
  const d = size === "card" ? 150 : 200;
  const stroke = size === "card" ? 20 : 26;
  const r = (d - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const gap = points.length > 1 ? 3 : 0;
  const lengths = points.map((p) =>
    total > 0 ? (Math.max(0, p.value) / total) * circumference : 0,
  );
  const offsets = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
  const uncoloured = points.map((p) => !p.color || p.color === "default");
  const colors = points.map((p, i): Color => {
    if (!uncoloured[i]) return p.color!;
    if (color) return color;
    const turn = uncoloured.slice(0, i).filter(Boolean).length;
    return CYCLE[turn % CYCLE.length]!;
  });
  const focus = hover === null ? null : points[hover]!;
  return (
    // Side by side when there is room for both, the legend under the ring in a narrow card.
    <div className={`@container ${size === "page" ? "py-4" : ""}`}>
      <div className="flex flex-col items-center gap-x-8 gap-y-4 @[26rem]:flex-row">
        <svg
          width={d}
          height={d}
          role="img"
          aria-label="Donut chart"
          className="shrink-0 -rotate-90"
        >
          <circle
            cx={d / 2}
            cy={d / 2}
            r={r}
            fill="none"
            strokeWidth={stroke}
            className="stroke-gray-950/[0.05]"
          />
          {points.map((p, i) => {
            const dash = Math.max(0, lengths[i]! - gap);
            return (
              <circle
                key={p.key ?? i}
                cx={d / 2}
                cy={d / 2}
                r={r}
                fill="none"
                stroke="currentColor"
                strokeWidth={hover === i ? stroke + 4 : stroke}
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={-offsets[i]!}
                className={`animate-chart-fade transition-[stroke-width,opacity] ${TEXT[colors[i]!]}`}
                style={{ animationDelay: `${i * 60}ms` }}
                opacity={hover === null || hover === i ? 1 : 0.35}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
              />
            );
          })}
          <g className="rotate-90" style={{ transformOrigin: "center" }}>
            <text
              x={d / 2}
              y={d / 2 + 2}
              textAnchor="middle"
              className={`fill-gray-950 font-semibold tabular-nums ${centreSize(format(focus ? focus.value : total), size)}`}
            >
              {format(focus ? focus.value : total)}
            </text>
            <text
              x={d / 2}
              y={d / 2 + 22}
              textAnchor="middle"
              className="fill-gray-500 text-[11px]"
            >
              {focus ? focus.label : "Total"}
            </text>
          </g>
        </svg>
        <ul className="flex w-full min-w-0 flex-1 flex-col gap-1.5 text-sm" aria-label="Legend">
          {points.map((p, i) => (
            <li
              key={p.key ?? i}
              className={`flex items-center gap-2 rounded-md px-1.5 py-0.5 transition-colors ${hover === i ? "bg-gray-950/[0.04]" : ""}`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
            >
              <span className={`size-2.5 shrink-0 rounded-full bg-current ${TEXT[colors[i]!]}`} />
              <span className="min-w-0 flex-1 truncate text-gray-700">{p.label}</span>
              <span className="font-medium text-gray-900 tabular-nums">{format(p.value)}</span>
              <span className="w-10 text-right text-xs text-gray-400 tabular-nums">
                {total > 0 ? `${Math.round((Math.max(0, p.value) / total) * 100)}%` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// The figure in the ring, smaller as it gets longer, so it stays inside.
function centreSize(text: string, size: ChartSize): string {
  if (text.length <= 5) return size === "card" ? "text-2xl" : "text-3xl";
  if (text.length <= 7) return size === "card" ? "text-xl" : "text-2xl";
  return size === "card" ? "text-base" : "text-xl";
}

// ---- Heatmap: a column per week, a square per day

const CELL = 12;
const GAP = 3;
const DAY_LABELS_W = 28;
const LEVEL_OPACITY = [0, 0.3, 0.55, 0.8, 1];

function HeatmapGrid({
  values,
  today,
  weeks,
  width,
  color,
  unit,
}: {
  values: Map<string, number>;
  today: string;
  weeks: number;
  width: number;
  color: Color;
  unit: string;
}) {
  const [hover, setHover] = useState<{ day: string; value: number } | null>(null);
  // As many weeks as fit, up to the chart's own number.
  const fit = Math.max(4, Math.floor((width - DAY_LABELS_W + GAP) / (CELL + GAP)));
  const shown = width > 0 ? Math.min(weeks, fit) : weeks;
  const h = heatmap(values, today, shown);
  const gridW = DAY_LABELS_W + shown * (CELL + GAP);
  const gridH = 18 + 7 * (CELL + GAP);
  return (
    <div className="flex flex-col gap-3">
      <svg
        width={gridW}
        height={gridH}
        role="img"
        aria-label="Heatmap"
        className={`block ${TEXT[color]}`}
      >
        {h.months.map((m) => (
          <text
            key={`${m.column}`}
            x={DAY_LABELS_W + m.column * (CELL + GAP)}
            y={11}
            className="fill-gray-500 text-[11px]"
          >
            {m.label}
          </text>
        ))}
        {["Mon", "Wed", "Fri"].map((label, i) => (
          <text
            key={label}
            x={0}
            y={18 + i * 2 * (CELL + GAP) + CELL - 2}
            className="fill-gray-400 text-[10px]"
          >
            {label}
          </text>
        ))}
        {h.weeks.map((column, c) =>
          column.map((cell, r) => (
            <rect
              key={cell.day}
              x={DAY_LABELS_W + c * (CELL + GAP)}
              y={18 + r * (CELL + GAP)}
              width={CELL}
              height={CELL}
              rx={3}
              className={cell.level === 0 ? "fill-gray-950/[0.06]" : ""}
              fill={cell.level === 0 ? undefined : "currentColor"}
              fillOpacity={cell.level === 0 ? undefined : LEVEL_OPACITY[cell.level]}
              opacity={cell.future ? 0.35 : 1}
              stroke={cell.day === today ? "currentColor" : undefined}
              strokeWidth={cell.day === today ? 1.5 : undefined}
              onPointerEnter={() => setHover({ day: cell.day, value: cell.value })}
              onPointerLeave={() => setHover(null)}
            >
              <title>{`${cell.day}: ${compactNumber(cell.value)} ${unit}`}</title>
            </rect>
          )),
        )}
      </svg>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-500">
        {hover ? (
          <span className="text-gray-800 tabular-nums">
            {dayLabel(hover.day)} · {compactNumber(hover.value)} {unit}
          </span>
        ) : (
          <>
            <Stat value={h.currentStreak} label="day streak" strong />
            <Stat value={h.longestStreak} label="longest" />
            <Stat
              value={h.activeDays}
              label={`of ${h.weeks.flat().filter((c) => !c.future).length} days`}
            />
          </>
        )}
        <span className={`ml-auto flex items-center gap-1 ${TEXT[color]}`} aria-hidden>
          <span className="mr-1 text-gray-400">Less</span>
          {LEVEL_OPACITY.map((o, i) => (
            <span
              key={o}
              className={`size-2.5 rounded-[3px] ${i === 0 ? "bg-gray-950/[0.06]" : "bg-current"}`}
              style={i === 0 ? undefined : { opacity: o }}
            />
          ))}
          <span className="ml-1 text-gray-400">More</span>
        </span>
      </div>
    </div>
  );
}

function Stat({ value, label, strong }: { value: number; label: string; strong?: boolean }) {
  return (
    <span>
      <span
        className={`tabular-nums ${strong ? "font-semibold text-gray-900" : "font-medium text-gray-700"}`}
      >
        {value}
      </span>{" "}
      {label}
    </span>
  );
}

function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
