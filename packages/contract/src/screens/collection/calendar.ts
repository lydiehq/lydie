import {
  addDays,
  calendarColumns,
  dateText,
  daysBetween,
  gridDays,
  parseDateValue,
  parseDay,
  rowValue,
  shiftAnchor,
  span,
  weekStart,
} from "../../collection/index.ts";
import type { CalendarMode, ViewParams } from "../../collection/index.ts";
// A calendar view on the phone: a month (or a week) of days, and the pages of one of them.
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewRow,
} from "../../database/index.ts";
import { deviceTimeZone } from "../../dates.ts";
import type { BodyOf, CollectionDay } from "./contract.ts";
import { listParams } from "./query.ts";
import type { Asking } from "./query.ts";

export const calendarMode = (view: DatabaseView): CalendarMode =>
  view.config.layout.calendarMode ?? "month";

// The pages with a date among the days around `anchor`, and no others.
export function calendarParams(
  definition: DatabaseDefinition,
  view: DatabaseView,
  property: DatabaseProperty,
  asking: Asking,
  anchor: string,
  search = "",
): ViewParams {
  const params = listParams(definition, view, asking, search);
  const days = gridDays(anchor, calendarMode(view));
  return {
    ...params,
    view: { config: { ...params.view?.config, groupBy: null } },
    window: {
      offset: 0,
      limit: 1000,
      range: { propertyId: property.id, start: days[0]!, end: addDays(days.at(-1)!, 1) },
    },
  };
}

// How many months (or weeks) `day` is after `from`.
export function pagesBetween(mode: CalendarMode, from: string, day: string): number {
  if (mode === "week") return daysBetween(weekStart(from), weekStart(day)) / 7;
  const months = (of: string) => Number(of.slice(0, 4)) * 12 + Number(of.slice(5, 7));
  return months(day) - months(from);
}

// The days drawn around `anchor`, in weeks.
export function shownDays(view: DatabaseView, anchor: string): string[] {
  const days = gridDays(anchor, calendarMode(view));
  return view.config.layout.showWeekends === false ? days.filter((_, i) => i % 7 < 5) : days;
}

// A month or a week without its pages: what a shell draws of the one beside the State's.
export function emptyDays(
  { mode, weekends, base, today }: Pick<BodyOf<"calendar">, "mode" | "weekends" | "base" | "today">,
  period: number,
): CollectionDay[] {
  const anchor = shiftAnchor(base, mode, period);
  const month = mode === "month" ? anchor.slice(0, 7) : null;
  return gridDays(anchor, mode)
    .filter((_, i) => weekends || i % 7 < 5)
    .map((day) => ({
      id: day,
      label: dayName(day),
      count: 0,
      today: day === today,
      outside: month !== null && !day.startsWith(month),
    }));
}

// The pages on each of `days`, a range on every day it covers.
export function rowsByDay(
  property: DatabaseProperty,
  rows: readonly ViewRow[],
  days: readonly string[],
): Map<string, ViewRow[]> {
  const timeZone = deviceTimeZone();
  const dated = rows.flatMap((row) => {
    const covers = span(dateText(property.type, rowValue(property, row), timeZone));
    return covers ? [{ row, ...covers }] : [];
  });
  return new Map(
    days.flatMap((day): [string, ViewRow[]][] => {
      const on = dated.filter(({ start, end }) => start <= day && day <= end).map(({ row }) => row);
      return on.length > 0 ? [[day, on]] : [];
    }),
  );
}

// The day listed under the grid: the one picked while it is on screen, else today, else the first.
export function selectedDay(
  view: DatabaseView,
  anchor: string,
  picked: string | null,
  today: string,
): string {
  const month = anchor.slice(0, 7);
  const isWeek = calendarMode(view) === "week";
  const days = shownDays(view, anchor).filter((day) => isWeek || day.startsWith(month));
  if (picked && days.includes(picked)) return picked;
  const holdsToday = isWeek ? gridDays(anchor, "week").includes(today) : today.startsWith(month);
  // Today can be a weekend day the view leaves out.
  return (holdsToday && days.filter((day) => day <= today).at(-1)) || days[0]!;
}

// What a page's second line says: its date only when that is more than the day it is listed under.
export function dayProperties(
  definition: DatabaseDefinition,
  view: DatabaseView,
  property: DatabaseProperty,
): { plain: DatabaseProperty[]; dated: DatabaseProperty[] } {
  const plain = calendarColumns(definition, view, property.id).map((column) => column.property);
  return { plain, dated: [property, ...plain] };
}

export function saysMore(property: DatabaseProperty, row: ViewRow): boolean {
  const parts = parseDateValue(rowValue(property, row));
  return parts !== null && (parts.end !== null || parts.start.length > 10);
}

export function dayName(day: string): string {
  return parseDay(day).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
