import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, DatabaseViewItem, HostBridge, LiveState } from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseView,
  ViewGroup,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ViewProvider } from "./context.tsx";
import { ListView } from "./ListView.tsx";
import { TableView } from "./table/TableView.tsx";

const T = "2026-11-13T00:00:00.000Z";
const NONE: never[] = [];

const view = {
  id: "v",
  name: "View",
  type: "table",
  config: {
    filter: null,
    sorts: [],
    groupBy: null,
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
  properties: [
    {
      id: "title",
      workspaceId: "ws",
      databaseId: "db",
      name: "title",
      type: "title",
      key: "title",
      config: {},
      sortKey: "title",
      createdAt: T,
      updatedAt: T,
      deletedAt: null,
    },
  ],
  views: [view],
} as unknown as DatabaseDefinition;

const row = (i: number): ViewRow => ({
  id: `r${i}`,
  title: `Page ${i}`,
  sortKey: String(i).padStart(4, "0"),
  properties: {},
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: null,
  subGroup: null,
  computed: {},
});

const frames = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
  });

type Window = { offset: number; limit: number };
type Entry = { listeners: Set<() => void>; answer: () => void };

// Each window is a query of its own, as in the app: one that was left keeps its last answer, and
// hears of a change after the one on screen.
// `closed`: how many of the pages are in the first of two groups.
function collection(initial: number, inClosed?: number) {
  let total = initial;
  let closed = inClosed;
  const windows = new Map<string, Entry & { handle: unknown }>();
  const open = (key: string, { offset, limit }: Window) => {
    let state: LiveState<DatabaseViewItem> = { data: NONE, isLoading: true, error: undefined };
    const listeners = new Set<() => void>();
    const answer = () => {
      const count = Math.max(0, Math.min(total, offset + limit) - offset);
      const rows = Array.from({ length: count }, (_, i) => {
        const at = row(offset + i);
        return { kind: "row", key: at.id, row: at } satisfies DatabaseViewItem;
      });
      const meta = { kind: "meta", key: "meta", total, offset, viewType: "table" } as const;
      const groups =
        closed === undefined
          ? []
          : [
              { key: "closed", subKey: null, count: closed, start: 0 },
              { key: "open", subKey: null, count: total - closed, start: closed },
            ].map(
              (group) => ({ kind: "group", key: group.key, group: group as ViewGroup }) as const,
            );
      state = { data: [...rows, ...groups, meta], isLoading: false, error: undefined };
      for (const listener of [...listeners]) listener();
    };
    const handle = {
      key,
      getSnapshot: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        if (state.isLoading) queueMicrotask(answer);
        return () => void listeners.delete(listener);
      },
    };
    return { handle, listeners, answer };
  };
  const idle = {
    key: "idle",
    getSnapshot: () => ({ data: NONE, isLoading: false, error: undefined }),
    subscribe: () => () => {},
  };
  const nothing = idle.getSnapshot();
  idle.getSnapshot = () => nothing;
  const backend = {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    execute: async () => {},
    query: async () => NONE,
    live: (name: string, params: { window?: Window }) => {
      if (name !== "database.view" || !params.window) return idle;
      const key = JSON.stringify([params.window.offset, params.window.limit]);
      const known = windows.get(key) ?? open(key, params.window);
      windows.set(key, known);
      return known.handle;
    },
  } as unknown as Backend;
  return {
    backend,
    async resize(next: number, nextClosed?: number) {
      total = next;
      closed = nextClosed;
      const shown = [...windows.values()].filter((w) => w.listeners.size > 0);
      const left = [...windows.values()].filter((w) => w.listeners.size === 0);
      await act(async () => {
        for (const w of shown) w.answer();
        await new Promise((done) => setTimeout(done, 40));
        for (const w of left) w.answer();
      });
      await frames();
    },
  };
}

function show(
  backend: Backend,
  View: () => React.ReactNode,
  shown = view,
  store: (key: string, value: unknown) => void = () => {},
) {
  const host = {
    app: {
      backend,
      storage: { get: () => null, set: store },
      historyScope: () => "default",
      notify() {},
      href: (path: string) => path,
      linkClicks: "app",
      activeTab: () => null,
      subscribeActiveTab: () => () => {},
    },
    contributions: { list: () => NONE, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  return render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ViewProvider
          definition={definition}
          savedView={view}
          view={shown}
          overlay={{}}
          overlayKey="overlay"
          params={{ databaseId: "db", viewId: "v" }}
          compact={false}
          fullWidth={false}
        >
          <View />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
}

afterEach(cleanup);

// Table: header and "New" beside the rows. List: a line of 34 or more px each, and "New".
const shownTotal = {
  table: () => Number(screen.getByRole("grid").getAttribute("aria-rowcount")),
  list: () =>
    Number.parseFloat(
      (screen.getByTestId("list-view").firstElementChild as HTMLElement).style.height,
    ),
};

for (const [name, View] of [
  ["table", TableView],
  ["list", ListView],
] as const) {
  test(`the ${name} follows 1,200 pages streaming in, and leaving again`, async () => {
    const { backend, resize } = collection(3);
    show(backend, () => <View />);
    await act(async () => {});
    const start = shownTotal[name]();
    for (const total of [600, 1200, 150, 3, 0, 120, 1200]) await resize(total);
    const full = shownTotal[name]();
    expect(full).toBeGreaterThan(start);
    expect(screen.getByText("Page 0")).toBeTruthy();
    await resize(3);
    expect(shownTotal[name]()).toBe(start);
  });
}

test("a list scrolled far down survives its pages leaving and coming back", async () => {
  const { backend, resize } = collection(1200);
  show(backend, () => <ListView />);
  await frames();
  const full = shownTotal.list();
  const list = screen.getByTestId("list-view");
  list.scrollTop = 30_000;
  fireEvent.scroll(list);
  await frames();
  expect(screen.queryByText("Page 0")).toBeNull();
  await resize(3);
  expect(shownTotal.list()).toBeLessThan(full);
  await resize(1200);
  expect(shownTotal.list()).toBe(full);
});

const grouped = {
  ...view,
  config: { ...view.config, groupBy: { propertyId: "title", collapsed: ["closed"] } },
} as unknown as DatabaseView;

for (const [name, View] of [
  ["table", TableView],
  ["list", ListView],
] as const)
  test(`a ${name} finds its pages again when the closed group above them shrinks`, async () => {
    const { backend, resize } = collection(650, 600);
    show(backend, () => <View />, grouped);
    await frames();
    expect(screen.getByText("Page 600")).toBeTruthy();
    await resize(53, 3);
    expect(screen.getByText("Page 3")).toBeTruthy();
    expect(screen.queryByText("Page 600")).toBeNull();
  });

test("a group closed in the table opens again in the list", async () => {
  const { backend } = collection(5, 2);
  const stored: unknown[] = [];
  show(
    backend,
    () => <ListView />,
    grouped,
    (_, value) => stored.push(value),
  );
  await frames();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(stored.at(-1)).toMatchObject({ groupBy: { collapsed: [] } });
});
