// The widgets themselves: small live cards for dashboard pages. Each is the embed's whole content,
// drawn as a card of its own (`data-embed-card`: the editor draws no box around it).
import { EmptyState } from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { daysUntil, greeting, parseWidget, periodProgress, weeksLived } from "./parse.ts";
import type { Period } from "./parse.ts";

const CARD =
  "w-full min-w-0 rounded-xl border border-gray-950/[0.08] bg-elevated p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)]";

export function WidgetEmbed({ target }: { target: string; sourceId?: string | null }) {
  const widget = parseWidget(target);
  let body: ReactNode;
  if (!widget) {
    body = (
      <EmptyState
        title={`Lydie has no widget “${target}”`}
        description="Try clock.widget, progress.widget#year, countdown.widget#2026-12-24 Christmas or life.widget#1990-01-31."
        className="py-4"
      />
    );
  } else if (widget.kind === "clock") body = <Clock />;
  else if (widget.kind === "progress") body = <PeriodProgress period={widget.period} />;
  else if (widget.kind === "countdown")
    body = <Countdown date={widget.date} label={widget.label} />;
  else body = <LifeInWeeks born={widget.born} years={widget.years} />;
  return (
    <div className={CARD} data-embed-card="" data-testid="widget" data-widget={widget?.kind}>
      {body}
    </div>
  );
}

// The time now, again every `every` ms (and when the tab comes back).
function useNow(every: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = setInterval(tick, every);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [every]);
  return now;
}

function Label({ children }: { children: ReactNode }) {
  return <div className="text-sm font-semibold text-gray-900">{children}</div>;
}

function Clock() {
  const now = useNow(1000);
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  return (
    <div className="flex flex-col gap-1">
      <div className="text-sm text-gray-500">{greeting(now)}</div>
      <div className="text-5xl font-semibold tracking-tight text-gray-950 tabular-nums">{time}</div>
      <div className="text-sm text-gray-600">{date}</div>
    </div>
  );
}

const SEGMENTS: Record<Period, (now: Date) => number> = {
  day: () => 24,
  week: () => 7,
  month: (now) => new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(),
  year: () => 12,
};

function PeriodProgress({ period }: { period: Period }) {
  const now = useNow(60_000);
  const p = periodProgress(period, now);
  const segments = SEGMENTS[period](now);
  const done = p.share * segments;
  const left =
    p.leftUnit === "hours"
      ? `${p.left} ${p.left === 1 ? "hour" : "hours"} left`
      : `${p.left} ${p.left === 1 ? "day" : "days"} left`;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <Label>{p.name}</Label>
        <span className="text-xs text-gray-500 tabular-nums">{left}</span>
      </div>
      <div className="text-5xl font-semibold tracking-tight text-gray-950 tabular-nums">
        {Math.floor(p.share * 100)}
        <span className="text-3xl text-gray-400">%</span>
      </div>
      <div className="flex gap-[3px]" aria-hidden>
        {Array.from({ length: segments }, (_, i) => {
          const fill = Math.max(0, Math.min(1, done - i));
          return (
            <span key={i} className="h-2 flex-1 overflow-hidden rounded-full bg-gray-950/[0.07]">
              <span
                className="block h-full rounded-full bg-blue-500"
                style={{ width: `${fill * 100}%` }}
              />
            </span>
          );
        })}
      </div>
    </div>
  );
}

function Countdown({ date, label }: { date: string; label: string }) {
  const now = useNow(60_000);
  const days = daysUntil(date, now);
  const when = new Date(`${date}T12:00:00`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const name = label || when;
  const line =
    days === 0
      ? `${name} is today`
      : days > 0
        ? `${days === 1 ? "day" : "days"} until ${name}`
        : `${-days === 1 ? "day" : "days"} since ${name}`;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-3">
        <span className="text-5xl font-semibold tracking-tight text-gray-950 tabular-nums">
          {days === 0 ? "🎉" : Math.abs(days)}
        </span>
        <span className="min-w-0 text-sm font-medium text-gray-700">{line}</span>
      </div>
      {label && <div className="text-xs text-gray-500">{when}</div>}
    </div>
  );
}

// Life in weeks: a column per year, a square per week, the weeks lived filled in.
function LifeInWeeks({ born, years }: { born: string; years: number }) {
  const now = useNow(3_600_000);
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
  const lived = weeksLived(born, now);
  const total = years * 52;
  // Whole years side by side in each row, as many as keep a week about 6 px wide; a little room
  // between years, more between rows of years.
  const perRow = Math.max(1, Math.floor(width / (52 * 6)));
  const yearGap = 4;
  const pitch = width > 0 ? (width - (perRow - 1) * yearGap) / (perRow * 52) : 6;
  const cell = Math.max(1.5, pitch - (pitch > 4 ? 1.5 : 0.75));
  const rows = Math.ceil(years / perRow);
  const rowH = pitch + 3;
  const age = Math.floor(lived / 52);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <Label>Life in weeks</Label>
        <span className="text-xs text-gray-500 tabular-nums">
          {lived.toLocaleString("en-US")} lived ·{" "}
          {Math.max(0, total - lived).toLocaleString("en-US")} to go
        </span>
      </div>
      <div ref={ref} className="w-full text-gray-700">
        {width > 0 && (
          <svg
            width={width}
            height={rows * rowH}
            className="block"
            aria-label={`${lived} of ${total} weeks lived`}
          >
            <title>{`${lived} of ${total} weeks lived, age ${age}`}</title>
            {Array.from({ length: years }, (_, year) => {
              const ox = (year % perRow) * (52 * pitch + yearGap);
              const oy = Math.floor(year / perRow) * rowH;
              return Array.from({ length: 52 }, (_, week) => {
                const n = year * 52 + week;
                return (
                  <rect
                    key={n}
                    x={ox + week * pitch}
                    y={oy}
                    width={cell}
                    height={cell}
                    rx={cell / 2}
                    className={
                      n === lived
                        ? "fill-red-500"
                        : n < lived
                          ? "fill-current"
                          : "fill-gray-950/[0.07]"
                    }
                    fillOpacity={n < lived ? 0.55 : undefined}
                  />
                );
              });
            })}
          </svg>
        )}
      </div>
      <div className="text-[11px] text-gray-400 tabular-nums">
        Age {age} · a row is {perRow === 1 ? "a year" : `${perRow} years`}, a dot a week, out of{" "}
        {years} years
      </div>
    </div>
  );
}
