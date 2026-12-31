// The table over a backend that has more pages than the window it loads.
import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, DatabaseViewItem, HostBridge, LiveState } from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ViewProvider } from "../context.tsx";
import { TableView } from "./TableView.tsx";

const T = "2026-11-13T00:00:00.000Z";
const NONE: never[] = [];
const COUNT = 3000;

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
const view = {
  id: "v",
  name: "Table",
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
  properties: [property("title", "title"), property("note", "text"), property("other", "text")],
  views: [view],
} as unknown as DatabaseDefinition;

const row = (i: number): ViewRow => ({
  id: `r${i}`,
  title: `Page ${i}`,
  sortKey: String(i).padStart(4, "0"),
  properties: { note: `note ${i}` },
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: null,
  subGroup: null,
  computed: {},
});
const windowOf = ({ offset = 0, limit = 0 }: { offset?: number; limit?: number } = {}) =>
  Array.from({ length: Math.max(0, Math.min(COUNT, offset + limit) - offset) }, (_, i) => {
    const at = row(offset + i);
    return { kind: "row", key: at.id, row: at } satisfies DatabaseViewItem;
  });

const clipboard = navigator.clipboard;
afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
});

function setup(
  write: () => Promise<void>,
  loaded: (window?: { offset: number; limit: number }) => DatabaseViewItem[] = windowOf,
  read: typeof loaded = windowOf,
) {
  const executed: string[] = [];
  const inputs: unknown[] = [];
  const emits: (() => void)[] = [];
  const told: string[] = [];
  const handles = new Map<string, unknown>();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
  Object.assign(globalThis, { ClipboardItem: class {} });
  const backend = {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    execute: async (id: string, input: unknown) => {
      executed.push(id);
      inputs.push(input);
    },
    query: async (_: string, params: { window: { offset: number; limit: number } }) =>
      read(params.window),
    live: (name: string, params: { window?: { offset: number; limit: number } }) => {
      const key = JSON.stringify([name, params]);
      if (handles.has(key)) return handles.get(key);
      const { offset = 0 } = params.window ?? {};
      const meta = { kind: "meta", key: "meta", total: COUNT, offset, viewType: "table" };
      const read = (): LiveState<DatabaseViewItem> => ({
        data: name === "database.view" ? [...loaded(params.window), meta as DatabaseViewItem] : [],
        isLoading: false,
        error: undefined,
      });
      let state = read();
      const listeners = new Set<() => void>();
      emits.push(() => {
        state = read();
        for (const listener of listeners) listener();
      });
      const handle = {
        key,
        getSnapshot: () => state,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      handles.set(key, handle);
      return handle;
    },
  } as unknown as Backend;
  const host = {
    app: {
      backend,
      storage: { get: () => null, set() {} },
      historyScope: () => "default",
      notify: ({ title }: { title: string }) => told.push(title),
      href: (path: string) => path,
      linkClicks: "app",
      activeTab: () => null,
      subscribeActiveTab: () => () => {},
    },
    contributions: { list: () => NONE, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  const table = (shown: DatabaseView) => (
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
          <TableView />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>
  );
  const { rerender } = render(table(view));
  const emit = () => {
    for (const run of emits) run();
  };
  return { executed, inputs, told, emit, show: (shown: DatabaseView) => rerender(table(shown)) };
}

test("cutting more cells than are loaded clears them only once they are on the clipboard", async () => {
  const cutAll = async (write: () => Promise<void>) => {
    const { executed, told } = setup(write);
    await act(async () => {});
    const grid = screen.getByRole("grid");
    grid.focus();
    await act(async () => fireEvent.keyDown(grid, { key: "ArrowDown" }));
    await act(async () => fireEvent.keyDown(grid, { key: "a", metaKey: true, shiftKey: true }));
    await act(async () => fireEvent.cut(grid));
    return { executed, told };
  };
  const refused = await cutAll(() => Promise.reject(new Error("Not allowed")));
  await waitFor(() => expect(refused.told).toEqual(["Could not save"]));
  expect(refused.executed).toEqual([]);
  cleanup();
  const { executed } = await cutAll(() => Promise.resolve());
  await waitFor(() => expect(executed).toEqual(["database.setValues"]));
});

test("a cut clears the pages it copied, also when others took their places meanwhile", async () => {
  let reordered = false;
  const { inputs } = setup(
    async () => {
      reordered = true;
    },
    windowOf,
    (window) => windowOf(window).map((item, i) => (reordered && i === 0 ? other : item)),
  );
  const added = { ...row(0), id: "added" };
  const other: DatabaseViewItem = { kind: "row", key: added.id, row: added };
  await act(async () => {});
  const grid = screen.getByRole("grid");
  grid.focus();
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(grid, { key: "a", metaKey: true, shiftKey: true }));
  await act(async () => fireEvent.cut(grid));
  await waitFor(() => expect(inputs).toHaveLength(1));
  const { updates } = inputs[0] as { updates: { rowId: string }[] };
  expect(updates.map(({ rowId }) => rowId)).toEqual(
    Array.from({ length: COUNT }, (_, i) => `r${i}`),
  );
});

test("a cell edited while the rows reorder is saved on the page it was opened on", async () => {
  let swapped = false;
  const { inputs, emit } = setup(
    () => Promise.resolve(),
    (window) => {
      const items = windowOf(window);
      return swapped ? [items[2]!, items[1]!, items[0]!, ...items.slice(3)] : items;
    },
  );
  await act(async () => {});
  const grid = screen.getByRole("grid");
  grid.focus();
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowRight" }));
  await act(async () => fireEvent.keyDown(grid, { key: "Enter" }));
  const field = await screen.findByRole("textbox", { name: "note" });
  await act(async () => fireEvent.change(field, { target: { value: "typed for r0" } }));
  swapped = true;
  await act(async () => emit());
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("textbox", { name: "note" }), { key: "Enter" }),
  );
  expect(inputs).toEqual([{ databaseId: "db", rowIds: ["r0"], set: { note: "typed for r0" } }]);
});

test("a cell edited while the columns move is saved in the property it was opened on", async () => {
  const { inputs, show } = setup(() => Promise.resolve());
  await act(async () => {});
  const grid = screen.getByRole("grid");
  grid.focus();
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowRight" }));
  await act(async () => fireEvent.keyDown(grid, { key: "Enter" }));
  const field = await screen.findByRole("textbox", { name: "note" });
  await act(async () => fireEvent.change(field, { target: { value: "typed in note" } }));
  const columns = ["title", "other", "note"].map((propertyId) => ({ propertyId, visible: true }));
  await act(async () => show({ ...view, config: { ...view.config, columns } }));
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("textbox", { name: "note" }), { key: "Enter" }),
  );
  expect(inputs).toEqual([{ databaseId: "db", rowIds: ["r0"], set: { note: "typed in note" } }]);
});

test("Delete and paste past the loaded rows change nothing when the pages moved meanwhile", async () => {
  let moved = false;
  const { inputs, told } = setup(
    () => Promise.resolve(),
    windowOf,
    // One page fewer before them all.
    ({ offset, limit } = { offset: 0, limit: 0 }) =>
      windowOf({ offset: offset + (moved ? 1 : 0), limit }),
  );
  await act(async () => {});
  const grid = screen.getByRole("grid");
  grid.focus();
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(grid, { key: "ArrowRight" }));
  await act(async () => fireEvent.keyDown(grid, { key: "a", metaKey: true, shiftKey: true }));
  const paste = () =>
    fireEvent.paste(grid, {
      clipboardData: { getData: (type: string) => (type === "text/plain" ? "new" : "") },
    });
  moved = true;
  await act(async () => fireEvent.keyDown(grid, { key: "Delete" }));
  await waitFor(() => expect(told).toEqual(["Could not save"]));
  await act(async () => paste());
  await waitFor(() => expect(told).toHaveLength(2));
  expect(inputs).toEqual([]);

  moved = false;
  await act(async () => fireEvent.keyDown(grid, { key: "Delete" }));
  await waitFor(() => expect(inputs).toHaveLength(1));
  const { updates } = inputs[0] as { updates: { rowId: string }[] };
  expect(updates.map(({ rowId }) => rowId)).toEqual(
    Array.from({ length: COUNT }, (_, i) => `r${i}`),
  );
});
