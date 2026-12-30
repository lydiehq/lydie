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
  properties: [property("title", "title"), property("note", "text")],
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

function setup(write: () => Promise<void>) {
  const executed: string[] = [];
  const told: string[] = [];
  const handles = new Map<string, unknown>();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
  Object.assign(globalThis, { ClipboardItem: class {} });
  const backend = {
    info: { mode: "local", workspaceId: "ws", persistent: true },
    execute: async (id: string) => void executed.push(id),
    query: async (_: string, params: { window: { offset: number; limit: number } }) =>
      windowOf(params.window),
    live: (name: string, params: { window?: { offset: number; limit: number } }) => {
      const key = JSON.stringify([name, params]);
      if (handles.has(key)) return handles.get(key);
      const { offset = 0 } = params.window ?? {};
      const meta = { kind: "meta", key: "meta", total: COUNT, offset, viewType: "table" };
      const data =
        name === "database.view" ? [...windowOf(params.window), meta as DatabaseViewItem] : [];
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
      notify: ({ title }: { title: string }) => told.push(title),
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
          <TableView />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
  return { executed, told };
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
