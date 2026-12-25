// A calendar view on the phone: a month (or a week) of days, and the pages of one of them.
import type { DatabaseDefinition, DatabaseProperty, DatabaseView, ViewRow } from "@lydie/contract";
import {
  addDays,
  calendarColumns,
  daysBetween,
  gridDays,
  parseDateValue,
  parseDay,
  rowValue,
  span,
  weekStart,
} from "@lydie/contract/collection";
import type { CalendarMode, ViewParams } from "@lydie/contract/collection";

import { listParams } from "./collection";
import type { Asking } from "./collection";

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

// The pages on each of `days`, a range on every day it covers.
export function rowsByDay(
  property: DatabaseProperty,
  rows: readonly ViewRow[],
  days: readonly string[],
): Map<string, ViewRow[]> {
  const dated = rows.flatMap((row) => {
    const covers = span(rowValue(property, row));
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
  return (holdsToday && days.findLast((day) => day <= today)) || days[0]!;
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
