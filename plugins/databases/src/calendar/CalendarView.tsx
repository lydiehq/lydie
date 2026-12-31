/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions -- the month grid is an ARIA grid of positioned days; days are reached through their buttons */
// The calendar: month or week, rows placed by a date property. Drag an event to another day to
// move it, drag its edges to change a range, click a day to create a row on it.
import { docPath, ownValue, PageLink, useApp, useBackend, useOps, useTab } from "@lydie/plugin-api";
import {
  addDays,
  calendarColumns,
  dateText,
  deviceTimeZone,
  gridDays,
  isEmptyValue,
  isStoredType,
  monthLabel,
  moveDate,
  PropertyValueView,
  relatedRows,
  rowValue,
  shiftAnchor,
  span,
  todayIso,
  useDatabaseView,
} from "@lydie/plugin-api/databases";
import type { CalendarMode, Column, DatabaseProperty, ViewRow } from "@lydie/plugin-api/databases";
import {
  AddRegular,
  Button,
  EmptyState,
  focusRingInsetClass,
  LeftRegular,
  RightRegular,
  Select,
  SelectItem,
} from "@lydie/plugin-api/ui";
import { memo, useState } from "react";
import type { DragEvent } from "react";

import { useViewContext } from "../context.tsx";
import { useDragState } from "../drag-state.ts";
import { notifyError } from "../notify.ts";
import { usePageScroll } from "../page-scroll.tsx";
import { rowMenuHandlers, useRowMenu } from "../row-menu.tsx";

const EVENT_MIME = "application/x-lydie-db-event";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// Events shown per day in the month grid; the rest are behind "+N more" (the week).
const MONTH_LIMIT = 4;

export function CalendarView() {
  const ctx = useViewContext();
  const { definition, view, params, updateView } = ctx;
  const page = usePageScroll();
  const ops = useOps();
  const app = useApp();
  const backend = useBackend();
  const tab = useTab();
  const layout = view.config.layout;
  const property = (definition.properties.find((p) => p.id === layout.calendarPropertyId) ??
    definition.properties.find((p) => p.type === "date")) as DatabaseProperty | undefined;
  const mode: CalendarMode = layout.calendarMode ?? "month";
  const [anchor, setAnchor] = useState(todayIso());
  const [over, setOver] = useDragState<string>();
  const days = gridDays(anchor, mode);
  const showWeekends = layout.showWeekends ?? true;
  const shownDays = showWeekends ? days : days.filter((_, i) => i % 7 < 5);
  const perWeek = showWeekends ? 7 : 5;
  const result = useDatabaseView(
    property
      ? {
          ...params,
          view: {
            ...params.view,
            config: { ...params.view?.config, groupBy: null, subGroupBy: null },
          },
          window: {
            offset: 0,
            limit: 1000,
            range: { propertyId: property.id, start: days[0]!, end: addDays(days.at(-1)!, 1) },
          },
        }
      : null,
  );
  const rowMenu = useRowMenu();
  const columns = property ? calendarColumns(definition, view, property.id) : [];

  if (!property) {
    return (
      <EmptyState
        title="No date property"
        description="Add a date property to place pages on the calendar."
      />
    );
  }

  // A created or updated time is the page's own: nothing on the calendar can set it.
  const canSetDate = isStoredType(property.type);
  const timeZone = deviceTimeZone();
  const byDay = new Map<string, { row: ViewRow; start: string; end: string }[]>();
  for (const row of result.rows) {
    const s = span(dateText(property.type, rowValue(property, row), timeZone));
    if (!s) continue;
    for (
      let d = s.start < days[0]! ? days[0]! : s.start;
      d <= s.end && d <= days.at(-1)!;
      d = addDays(d, 1)
    ) {
      const list = byDay.get(d) ?? [];
      list.push({ row, ...s });
      byDay.set(d, list);
    }
  }

  const onDrop = (event: DragEvent, day: string) => {
    const raw = event.dataTransfer.getData(EVENT_MIME);
    setOver(null);
    if (!raw) return;
    event.preventDefault();
    const drag = JSON.parse(raw) as {
      id: string;
      mode: "move" | "start" | "end";
      from: string;
      value: string;
    };
    if (drag.from === day) return;
    const next = moveDate(drag.value, drag.mode, drag.from, day);
    if (!next) return;
    const set = { databaseId: ctx.databaseId, rowIds: [drag.id], set: { [property.id]: next } };
    // A range on a property without end dates turns them on, in the same undo step.
    const write =
      next.includes("/") && !property.config.range
        ? backend.transaction(
            "Change date range",
            async (tx) => {
              await tx.database.updateProperty({
                id: property.id,
                config: { ...property.config, range: true },
              });
              await tx.database.setValues(set);
            },
            { scope: tab?.id ?? app.historyScope() },
          )
        : ops.database.setValues(set, {
            label: drag.mode === "move" ? "Move date" : "Change date range",
          });
    void write.catch(notifyError(app, "Could not change the date"));
  };

  const startDrag = (
    event: DragEvent,
    row: ViewRow,
    mode: "move" | "start" | "end",
    from: string,
  ) => {
    event.stopPropagation();
    if (mode === "move") {
      // The drag starts on the event's link; the chip is what the pointer holds.
      const box = event.currentTarget.getBoundingClientRect();
      event.dataTransfer.setDragImage(
        event.currentTarget,
        event.clientX - box.left,
        event.clientY - box.top,
      );
    }
    event.dataTransfer.setData(
      EVENT_MIME,
      JSON.stringify({ id: row.id, mode, from, value: ownValue(row.properties, property.key) }),
    );
    event.dataTransfer.effectAllowed = "move";
  };

  const today = todayIso();
  return (
    <div className={`flex grow flex-col ${page ? "" : "min-h-0"}`} data-testid="calendar-view">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <h3 className="text-sm font-medium text-gray-900" aria-live="polite">
          {mode === "week" ? `Week of ${days[0]}` : monthLabel(anchor)}
        </h3>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous"
            onPress={() => setAnchor(shiftAnchor(anchor, mode, -1))}
          >
            <LeftRegular aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" onPress={() => setAnchor(todayIso())}>
            Today
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next"
            onPress={() => setAnchor(shiftAnchor(anchor, mode, 1))}
          >
            <RightRegular aria-hidden />
          </Button>
          <Select
            aria-label="Calendar range"
            variant="ghost"
            selectedKey={mode}
            onSelectionChange={(key) =>
              key !== null &&
              updateView(
                { layout: { ...layout, calendarMode: key as CalendarMode } },
                { label: "Calendar range" },
              )
            }
          >
            <SelectItem id="month">Month</SelectItem>
            <SelectItem id="week">Week</SelectItem>
          </Select>
        </div>
      </div>
      <div
        role="grid"
        aria-label="Calendar"
        className={`grid grow ${page ? "" : "min-h-0 overflow-auto"} border-t border-l border-gray-100`}
        // The rows of days are implicit, so only they stretch to fill the height.
        style={{
          gridTemplateColumns: `repeat(${perWeek}, minmax(0, 1fr))`,
          gridTemplateRows: "max-content",
        }}
        {...rowMenuHandlers(rowMenu.open)}
      >
        {WEEKDAYS.slice(0, perWeek).map((d) => (
          <div
            key={d}
            role="columnheader"
            className="border-r border-b border-gray-100 px-2 py-1 text-xs text-gray-500"
          >
            {d}
          </div>
        ))}
        {shownDays.map((day) => {
          const events = byDay.get(day) ?? [];
          const outside = mode === "month" && day.slice(0, 7) !== anchor.slice(0, 7);
          return (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the day's "+" button creates from the keyboard
            <div
              key={day}
              role="gridcell"
              aria-label={day}
              data-day={day}
              onClick={(event) => {
                if (!canSetDate || (event.target as HTMLElement).closest("[data-event]")) return;
                void ctx
                  .createRow({ values: { [property.id]: day } })
                  .then((id) => ctx.peekRow(id));
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(EVENT_MIME)) return;
                event.preventDefault();
                setOver(day);
              }}
              onDragLeave={() => setOver((o) => (o === day ? null : o))}
              onDrop={(event) => onDrop(event, day)}
              className={`group/day flex min-w-0 flex-col gap-0.5 overflow-hidden border-r border-b border-gray-100 p-1 ${mode === "week" ? "min-h-80" : "min-h-24"} ${outside ? "bg-gray-50/70" : ""} ${over === day ? "bg-blue-50" : ""}`}
            >
              <div className="flex items-center justify-between">
                <span
                  className={`text-xs ${day === today ? "rounded-full bg-red-500 px-1.5 text-white" : outside ? "text-gray-400" : "text-gray-600"}`}
                >
                  {Number(day.slice(8))}
                </span>
                {canSetDate && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`New on ${day}`}
                    onPress={() =>
                      void ctx
                        .createRow({ values: { [property.id]: day } })
                        .then((id) => ctx.peekRow(id))
                    }
                    className="text-gray-400 opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100"
                  >
                    <AddRegular aria-hidden />
                  </Button>
                )}
              </div>
              {events.length > MONTH_LIMIT && mode === "month" && (
                <Button
                  variant="ghost"
                  size="xs"
                  onPress={() => {
                    setAnchor(day);
                    updateView(
                      { layout: { ...layout, calendarMode: "week" } },
                      { label: "Calendar range" },
                    );
                  }}
                  className="order-last justify-start font-normal text-gray-500"
                >
                  +{events.length - MONTH_LIMIT} more
                </Button>
              )}
              {(mode === "month" ? events.slice(0, MONTH_LIMIT) : events).map(
                ({ row, start, end }) => {
                  const isNamed = day === shownDays.find((d) => d >= start);
                  // A later day holds the same text unseen, so the bar is as tall on each of them.
                  const text = isNamed ? "" : "invisible";
                  return (
                    <div
                      key={row.id}
                      data-event={row.id}
                      data-menu-row={row.id}
                      data-menu-title={row.title}
                      draggable={canSetDate}
                      onDragStart={(event) => startDrag(event, row, "move", day)}
                      className={`group/event relative flex flex-col rounded px-1 ${rowMenu.openId === row.id ? "bg-blue-200" : "bg-blue-100"} text-xs text-blue-950 ${day === start ? "" : "-ml-1 rounded-l-none"} ${day === end ? "" : "-mr-1 rounded-r-none"}`}
                    >
                      {day === start && start !== end && (
                        <span
                          draggable
                          aria-hidden
                          data-edge="start"
                          onDragStart={(event) => startDrag(event, row, "start", day)}
                          className="absolute top-0 left-0 h-full w-1.5 cursor-ew-resize"
                        />
                      )}
                      {/* A link to the page: a plain click opens it to the side, a modified one as any
                        link. */}
                      <PageLink
                        path={docPath(row.id)}
                        title={row.title}
                        {...(isNamed ? {} : { "aria-label": row.title || "Untitled" })}
                        onClick={(event) => event.stopPropagation()}
                        onOpen={(mode) =>
                          mode === "replace" ? ctx.peekRow(row.id) : app.openDoc(row.id, { mode })
                        }
                        className={`min-w-0 truncate rounded text-left ${focusRingInsetClass}`}
                      >
                        <span className={text}>{row.title || "Untitled"}</span>
                      </PageLink>
                      <div className={text}>
                        <EventProperties row={row} columns={columns} wrap={mode === "week"} />
                      </div>
                      {day === end && (
                        <span
                          draggable
                          aria-hidden
                          data-edge="end"
                          onDragStart={(event) => startDrag(event, row, "end", day)}
                          className="absolute top-0 right-0 h-full w-1.5 cursor-ew-resize"
                        />
                      )}
                    </div>
                  );
                },
              )}
            </div>
          );
        })}
      </div>
      {rowMenu.element}
    </div>
  );
}

// The view's visible properties that have a value, on one line in a month's cell and on at most
// three in a week's.
export const EventProperties = memo(function EventProperties({
  row,
  columns,
  wrap,
}: {
  row: ViewRow;
  columns: readonly Column[];
  wrap: boolean;
}) {
  const shown = columns.flatMap((column) => {
    const value = rowValue(column.property, row);
    return isEmptyValue(value) && column.property.type !== "checkbox" ? [] : [{ column, value }];
  });
  if (shown.length === 0) return null;
  return (
    <div
      data-testid="event-properties"
      className={`flex min-w-0 gap-x-1.5 overflow-hidden text-[11px] leading-5 text-blue-950/70 ${wrap ? "max-h-15 flex-wrap" : "h-5"}`}
    >
      {shown.map(({ column, value }) => (
        <span
          key={column.property.id}
          title={column.property.name}
          className="flex max-w-full min-w-0 shrink-0 items-center overflow-hidden"
        >
          <PropertyValueView
            property={column.property}
            value={value}
            related={relatedRows(column.property, row)}
            maxRelated={1}
          />
        </span>
      ))}
    </div>
  );
});
