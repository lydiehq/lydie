import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, DatabaseViewItem, HostBridge, LiveState } from "@lydie/plugin-api";
import { addDays, gridDays, todayIso } from "@lydie/plugin-api/databases";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewColumn,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { act, cleanup, render, screen, within } from "@testing-library/react";

import { ViewProvider } from "../context.tsx";
import { CalendarView } from "./CalendarView.tsx";

afterEach(cleanup);

const T = "2026-11-13T00:00:00.000Z";
const NONE: never[] = [];

const property = (id: string, type: DatabaseProperty["type"]): DatabaseProperty => ({
  id,
  workspaceId: "ws",
  databaseId: "db",
  name: id,
  type,
  key: id,
  config: type === "select" ? { options: [{ id: "o1", name: "Doing", color: "blue" }] } : {},
  sortKey: id,
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});
const properties = [
  property("title", "title"),
  property("when", "date"),
  property("status", "select"),
  property("place", "text"),
  property("done", "checkbox"),
  property("notes", "text"),
  property("made", "createdTime"),
];

const today = todayIso();
const row = (id: string, title: string, values: Record<string, unknown>): ViewRow => ({
  id,
  title,
  sortKey: id,
  properties: { when: today, ...values },
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: null,
  subGroup: null,
  computed: {},
});
const rows = [
  row("r1", "Standup", { status: "Doing", place: "Room 4", done: false }),
  row("r2", "Lunch", {}),
];

function setup(columns: ViewColumn[], calendarPropertyId = "when", shown = rows) {
  const view = {
    id: "v",
    name: "Calendar",
    type: "calendar",
    config: {
      filter: null,
      sorts: [],
      groupBy: null,
      subGroupBy: null,
      columns,
      limit: null,
      summaries: {},
      layout: { calendarPropertyId },
      extra: {},
    },
  } as unknown as DatabaseView;
  const definition = {
    database: { id: "db", config: {} },
    properties,
    views: [view],
  } as unknown as DatabaseDefinition;
  const backend = {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    live: (name: string, params: unknown) => {
      const meta = { kind: "meta", key: "meta", total: shown.length, offset: 0 };
      const data: DatabaseViewItem[] =
        name === "database.view"
          ? [
              ...shown.map((r): DatabaseViewItem => ({ kind: "row", key: r.id, row: r })),
              meta as DatabaseViewItem,
            ]
          : [];
      const state: LiveState<DatabaseViewItem> = { data, isLoading: false, error: undefined };
      return {
        key: JSON.stringify([name, params]),
        getSnapshot: () => state,
        subscribe: () => () => {},
      };
    },
  } as unknown as Backend;
  const host = {
    app: {
      backend,
      storage: { get: () => null, set() {} },
      href: (path: string) => path,
      linkClicks: "app",
      activeTab: () => null,
      subscribeActiveTab: () => () => {},
    },
    contributions: { list: () => NONE, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ViewProvider
          definition={definition}
          savedView={view}
          view={view}
          overlay={{}}
          overlayKey="overlay"
          params={{ databaseId: "db", viewId: "v" }}
          compact={false}
          fullWidth={false}
        >
          <CalendarView />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
}

const event = (id: string) => document.querySelector<HTMLElement>(`[data-event="${id}"]`)!;

test("a calendar item is only its title until properties are ticked", async () => {
  setup([]);
  await act(async () => {});
  expect(event("r1").textContent).toBe("Standup");
  expect(document.querySelector("[data-testid=event-properties]")).toBeNull();
});

test("a calendar item shows its ticked properties that have a value", async () => {
  setup([
    { propertyId: "when", visible: true },
    { propertyId: "status", visible: true },
    { propertyId: "place", visible: true },
    { propertyId: "done", visible: true },
    { propertyId: "notes", visible: false },
  ]);
  await act(async () => {});
  const values = within(event("r1")).getByTestId("event-properties");
  expect(within(values).getByText("Doing")).toBeDefined();
  expect(within(values).getByText("Room 4")).toBeDefined();
  expect(within(values).getByRole("img", { name: "Unchecked" })).toBeDefined();
  expect(values.querySelectorAll("[title]").length).toBe(3);
  expect(within(values).queryByTitle("when")).toBeNull();
  expect(within(event("r1")).getByRole("link", { name: "Standup" })).toBeDefined();

  // Only the checkbox, which reads as unchecked when empty, is left for a page without values.
  const lunch = within(event("r2")).getByTestId("event-properties");
  expect(lunch.querySelectorAll("[title]").length).toBe(1);
  expect(within(lunch).getByRole("img", { name: "Unchecked" })).toBeDefined();
  expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(27);
});

test("pages stand on the local day they were made, which nothing here can change", async () => {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  setup([], "made", [{ ...row("r1", "Standup", { when: null }), createdAt: noon.toISOString() }]);
  await act(async () => {});
  expect(event("r1").closest("[data-day]")!.getAttribute("data-day")).toBe(today);
  expect(event("r1").getAttribute("draggable")).toBe("false");
  expect(screen.queryByRole("button", { name: `New on ${today}` })).toBeNull();
});

// No layout here: a bar as tall on every day is one that holds the same text on every day.
test("a range is a bar on each of its days, named on the first", async () => {
  const [monday] = gridDays(today, "week");
  const days = [0, 1, 2].map((n) => addDays(monday!, n));
  setup([{ propertyId: "place", visible: true }], "when", [
    row("r1", "Trip", { when: `${days[0]}/${days[2]}`, place: "Room 4" }),
  ]);
  await act(async () => {});
  const bars = [...document.querySelectorAll<HTMLElement>("[data-event=r1]")];
  expect(bars.map((el) => el.closest("[data-day]")!.getAttribute("data-day"))).toEqual(days);
  expect(bars.map((el) => el.textContent)).toEqual(["TripRoom 4", "TripRoom 4", "TripRoom 4"]);
  const isUnseen = (el: HTMLElement) => within(el).getByText("Trip").matches(".invisible");
  expect(bars.map(isUnseen)).toEqual([false, true, true]);
});

test("only the days stretch to the calendar's height, not the weekdays above them", async () => {
  setup([]);
  await act(async () => {});
  expect(screen.getByRole("grid").style.gridTemplateRows).toBe("max-content");
});
