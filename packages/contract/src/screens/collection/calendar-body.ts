import { gridDays, monthLabel, shiftAnchor } from "../../collection/index.ts";
import { isStoredType } from "../../database/index.ts";
import type { DatabaseProperty, ViewRow } from "../../database/index.ts";
import { createTicks, failure, lineOf, pageOf } from "./body.ts";
import type { Body, BodyPorts, Shown } from "./body.ts";
import {
  calendarMode,
  calendarParams,
  dayName,
  dayProperties,
  emptyDays,
  pagesBetween,
  rowsByDay,
  saysMore,
  selectedDay,
  shownDays,
} from "./calendar.ts";
import type { BodyOf } from "./contract.ts";
import { createViewReader } from "./list.ts";
import { placingDate } from "./query.ts";
import { leadingCheck } from "./values.ts";

// The pages of a day that are fetched before they are opened: about what is left of a phone's screen.
const NEXT = 8;

export type CalendarBody = Body & {
  // The value that puts a new page on the selected day; null where that cannot be set.
  dayValue(): Record<string, string> | null;
};

export function calendarBody(ports: BodyPorts, first: Shown): CalendarBody {
  const { send, changed, onScreen } = ports;
  const reader = createViewReader(ports.views);
  const ticks = createTicks(ports);
  const base = first.asking.today;
  let shown = first;
  let period = 0;
  let picked: string | null = null;

  const property = () => placingDate(shown.definition, shown.view);
  const anchor = () => shiftAnchor(base, calendarMode(shown.view), period);
  const selected = () => selectedDay(shown.view, anchor(), picked, shown.asking.today);
  // Of the same pages, days and settings the same: a tap on a day asks three times.
  let sorted: { by: readonly unknown[]; days: Map<string, ViewRow[]> } | null = null;
  const byDay = (of: DatabaseProperty) => {
    const { rows } = reader.getSnapshot();
    const by = [of, rows, shown.view, period];
    if (!sorted || by.some((each, i) => each !== sorted!.by[i]))
      sorted = { by, days: rowsByDay(of, rows, shownDays(shown.view, anchor())) };
    return sorted.days;
  };
  const canAdd = (of: DatabaseProperty | undefined): of is DatabaseProperty =>
    shown.canEdit && of !== undefined && isStoredType(of.type);

  const ask = () => {
    const of = property();
    const { definition, view, asking, search } = shown;
    if (of) reader.ask(calendarParams(definition, view, of, asking, anchor(), search));
  };
  const look = () => {
    const of = property();
    const listed = of ? (byDay(of).get(selected()) ?? []) : [];
    onScreen(listed.slice(0, NEXT).map((row) => row.id));
  };

  const state = (): BodyOf<"calendar"> => {
    const { definition, view, names, search, asking } = shown;
    const { today } = asking;
    const mode = calendarMode(view);
    const day = selected();
    const of = property();
    const shared = {
      kind: "calendar" as const,
      mode,
      weekends: view.config.layout.showWeekends !== false,
      base,
      period,
      title: monthLabel(day),
      today,
      selected: day,
      selectedLabel: dayName(day),
      canAdd: canAdd(of),
    };
    if (!of)
      return {
        ...shared,
        phase: "empty",
        message: "A calendar needs a date property to place pages by",
        days: [],
        check: null,
        hasValues: false,
        rows: [],
      };
    const { answers, error } = reader.getSnapshot();
    const isLoading = answers?.window?.range?.start !== gridDays(anchor(), mode)[0];
    const found = byDay(of);
    const listed = found.get(day) ?? [];
    const { plain, dated } = dayProperties(definition, view, of);
    const { check, rest } = leadingCheck(plain);
    const { rest: datedRest } = leadingCheck(dated);
    const status = (): Pick<BodyOf<"calendar">, "phase" | "message"> => {
      if (listed.length > 0) return { phase: "ready", message: null };
      if (error) return { phase: "failed", message: failure(error) };
      if (isLoading) return { phase: "loading", message: null };
      return {
        phase: "empty",
        message: search ? `No pages match “${search}” on this day` : "No pages on this day",
      };
    };
    return {
      ...shared,
      ...status(),
      days: emptyDays(shared, period).map((each) => ({
        ...each,
        count: found.get(each.id)?.length ?? 0,
      })),
      check: check ? { id: check.id, name: check.name } : null,
      hasValues: rest.length > 0 || listed.some((row) => saysMore(of, row)),
      rows: listed.map((row: ViewRow, position) => ({
        ...pageOf(row),
        position,
        checked: check ? ticks.isOn(check, row) : false,
        values: lineOf(saysMore(of, row) ? datedRest : rest, row, names),
      })),
    };
  };

  const body: CalendarBody = {
    show(next) {
      shown = next;
      ask();
    },
    state,
    act(action) {
      switch (action.type) {
        case "showPeriod":
          if (action.period === period) return;
          period = action.period;
          ask();
          changed();
          look();
          return;
        case "pickDay": {
          picked = action.day;
          changed();
          look();
          const at = pagesBetween(calendarMode(shown.view), base, action.day);
          if (at !== period) send({ type: "scrollToPeriod", period: at });
          return;
        }
        case "pressCell": {
          const row = reader.getSnapshot().rows.find(({ id }) => id === action.page);
          const box = shown.definition.properties.find((p) => p.id === action.property);
          if (shown.canEdit && row && box?.type === "checkbox") ticks.press(box, row);
          return;
        }
      }
    },
    connect: () =>
      reader.subscribe(() => {
        changed();
        look();
      }),
    dayValue() {
      const of = property();
      return canAdd(of) ? { [of.id]: selected() } : null;
    },
  };
  body.show(first);
  return body;
}
