// A long board column renders the cards near its viewport only, and places a drop from the
// cards' heights rather than their boxes.
import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, DatabaseViewItem, HostBridge, LiveState } from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  DatabaseViewParams,
  ViewGroup,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ViewProvider } from "../context.tsx";
import { BoardView } from "./BoardView.tsx";

afterEach(cleanup);

const T = "2026-11-13T00:00:00.000Z";
const NONE: never[] = [];
const COUNT = 1000;

const property = (id: string, type: DatabaseProperty["type"]): DatabaseProperty => ({
  id,
  workspaceId: "ws",
  databaseId: "db",
  name: id,
  type,
  key: id,
  config: {},
  sortKey: id,
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});
const status = property("status", "select");
const team = property("team", "select");
const view = {
  id: "v",
  name: "Board",
  type: "board",
  config: {
    filter: null,
    sorts: [],
    groupBy: { propertyId: "status", direction: "asc" },
    subGroupBy: null,
    columns: [],
    limit: null,
    summaries: {},
    layout: {},
    extra: {},
  },
} as unknown as DatabaseView;
const definition = {
  database: { id: "db", config: {} },
  properties: [property("title", "title"), status, team],
  views: [view],
} as unknown as DatabaseDefinition;

const row = (i: number): ViewRow => ({
  id: `r${i}`,
  title: `Card ${i}`,
  sortKey: String(i).padStart(4, "0"),
  properties: { status: "Todo" },
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: "Todo",
  subGroup: null,
  computed: {},
});
const rows = Array.from({ length: COUNT }, (_, i) => row(i));

function setup(
  count = COUNT,
  shown = view,
  groups: ViewGroup[] = [{ key: "Todo", subKey: null, count, start: 0 }],
  columns = groups,
) {
  const handles = new Map<string, unknown>();
  const executed: [string, unknown][] = [];
  const backend = {
    execute: async (id: string, input: unknown) => void executed.push([id, input]),
    info: { mode: "local", workspaceId: "ws", persistent: true },
    live: (
      name: string,
      params: { window?: { limit: number }; view?: DatabaseViewParams["view"] },
    ) => {
      const key = JSON.stringify([name, params]);
      if (handles.has(key)) return handles.get(key);
      const meta = { kind: "meta", key: "meta", total: count, offset: 0, viewType: "board" };
      const data: DatabaseViewItem[] =
        name !== "database.view"
          ? []
          : params.window?.limit === 0
            ? [
                // Asked without lanes: the columns alone.
                ...(params.view?.config?.subGroupBy === null ? columns : groups).map(
                  (group): DatabaseViewItem => ({
                    kind: "group",
                    key: JSON.stringify([group.subKey, group.key]),
                    group,
                  }),
                ),
                meta as DatabaseViewItem,
              ]
            : [
                ...rows
                  .slice(0, Math.min(count, params.window?.limit ?? 0))
                  .map((r): DatabaseViewItem => ({ kind: "row", key: r.id, row: r })),
                meta as DatabaseViewItem,
              ];
      const state: LiveState<DatabaseViewItem> = { data, isLoading: false, error: undefined };
      const handle = { key, getSnapshot: () => state, subscribe: () => () => {} };
      handles.set(key, handle);
      return handle;
    },
  } as unknown as Backend;
  const host = {
    app: {
      backend,
      storage: { get: () => null, set() {} },
      historyScope: () => "default",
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
          savedView={shown}
          view={shown}
          overlay={{}}
          overlayKey="overlay"
          params={{ databaseId: "db", viewId: "v" }}
          compact={false}
          fullWidth={false}
        >
          <BoardView />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
  return { executed };
}

const cards = () =>
  [...document.querySelectorAll<HTMLElement>("[data-card]")].map((c) => c.dataset.card);

test("a long column renders the cards near its viewport, and more as it scrolls", async () => {
  window.innerHeight = 600;
  setup();
  await act(async () => {});
  const list = screen.getByTestId("column-cards");
  // Load the whole column: it grows by pages as it scrolls to its end.
  for (let i = 0; i < 25; i++) {
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 0 });
    await act(async () => fireEvent.scroll(list));
  }
  expect(screen.getByRole("group", { name: "Todo column" })).toBeDefined();
  const first = cards();
  expect(first[0]).toBe("r0");
  expect(first.length).toBeLessThan(40);

  // 72 px a card and 6 between: card 100 starts at 7,800 px.
  list.scrollTop = 7800;
  Object.defineProperty(list, "scrollHeight", { configurable: true, value: 100_000 });
  Object.defineProperty(list, "clientHeight", { configurable: true, value: 600 });
  await act(async () => fireEvent.scroll(list));
  const later = cards();
  expect(later).toContain("r100");
  expect(later).not.toContain("r0");
  expect(later.length).toBeLessThan(40);

  // Just past the middle of card 100 (the list's top at 0, its 4 px padding) drops after it.
  const transfer = { types: ["application/x-lydie-db-card"], dropEffect: "none" };
  // A mouse event: the test DOM's drag events leave `clientY` out.
  const dragTo = (y: number) =>
    act(async () => {
      const event = new MouseEvent("dragover", {
        bubbles: true,
        cancelable: true,
        clientY: y - 7800 + 4,
      });
      Object.defineProperty(event, "dataTransfer", { value: transfer });
      list.dispatchEvent(event);
    });
  const lineBefore = (id: string) =>
    document
      .querySelector(`[data-card="${id}"]`)!
      .previousElementSibling?.hasAttribute("data-drop-line") ?? false;
  await dragTo(7800 + 37);
  expect(lineBefore("r101")).toBe(true);
  await dragTo(7800 + 35);
  expect(lineBefore("r100")).toBe(true);
  expect(lineBefore("r101")).toBe(false);
});

test("a card dragged within its column lands where the line was, whichever way it went", async () => {
  // Cards 72 px high and 6 apart: the middle of card n is at 78n + 36.
  const between = (n: number) => 78 * n + 36 + 39;
  const drop = async (moving: number, y: number, shown = view) => {
    const { executed } = setup(4, shown);
    await act(async () => {});
    const list = screen.getByTestId("column-cards");
    const data = JSON.stringify({ row: row(moving), key: "Todo", sub: null });
    for (const type of ["dragover", "drop"]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y + 4 });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          types: ["application/x-lydie-db-card"],
          getData: (kind: string) => (kind === "application/x-lydie-db-card" ? data : ""),
        },
      });
      await act(async () => void list.dispatchEvent(event));
    }
    cleanup();
    return executed.map(([id, input]) => {
      const { beforeId, afterId } = input as { beforeId?: string; afterId?: string };
      return `${id} ${beforeId ? `before ${beforeId}` : `after ${afterId}`}`;
    });
  };
  expect(await drop(0, between(1))).toEqual(["database.moveRow before r2"]);
  expect(await drop(3, between(0))).toEqual(["database.moveRow before r1"]);
  expect(await drop(1, between(3))).toEqual(["database.moveRow after r3"]);
  // The property it is sorted by is deleted: the cards are in their own order.
  const sorts = [{ propertyId: "gone", direction: "asc" as const }];
  const unsorted = { ...view, config: { ...view.config, sorts } };
  expect(await drop(0, between(1), unsorted)).toEqual(["database.moveRow before r2"]);
  // On either side of itself it stays: nothing to write, or to undo.
  expect(await drop(1, between(0))).toEqual([]);
  expect(await drop(1, between(1))).toEqual([]);
});

test("a sorted board shows no place for a dragged card, only the column", async () => {
  const sorts = [{ propertyId: "title", direction: "asc" as const }];
  setup(4, { ...view, config: { ...view.config, sorts } });
  await act(async () => {});
  const event = new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY: 100 });
  const dataTransfer = { types: ["application/x-lydie-db-card"], dropEffect: "none" };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  await act(async () => void screen.getByTestId("column-cards").dispatchEvent(event));
  expect(document.querySelector("[data-drop-line]")).toBeNull();
  expect(document.querySelector("[data-drop-target]")).toBe(
    screen.getByRole("group", { name: "Todo column" }),
  );
});

test("lanes that each hide other empty columns line up, in the columns' own order", async () => {
  const lanes = {
    ...view,
    config: {
      ...view.config,
      groupBy: { propertyId: "status", direction: "asc" as const, hideEmpty: true },
      subGroupBy: { propertyId: "team", direction: "asc" as const },
    },
  };
  const group = (subKey: string | null, key: string, count: number): ViewGroup => ({
    key,
    subKey,
    count,
    start: 0,
  });
  setup(
    1,
    lanes,
    [group("X", "Todo", 1), group("X", "Done", 1), group("Y", "Doing", 1)],
    [
      group(null, "Todo", 1),
      group(null, "Doing", 1),
      group(null, "Done", 1),
      group(null, "Cut", 0),
    ],
  );
  await act(async () => {});
  const columns = [...document.querySelectorAll("section")].map((lane) =>
    [...lane.querySelectorAll<HTMLElement>("[data-group]")].map((c) => c.dataset.group),
  );
  const row = ['"Todo"', '"Doing"', '"Done"'];
  expect(columns).toEqual([row, row]);
});
