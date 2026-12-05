import { afterEach, expect, mock, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import type { DatabaseDefinition, DatabaseView } from "@lydie/plugin-api/databases";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ViewProvider } from "./context.tsx";
import { rowMenuHandlers, rowMenuItems, useRowMenu } from "./row-menu.tsx";

afterEach(cleanup);

const NONE: never[] = [];

const labels = (items: ReturnType<typeof rowMenuItems>) =>
  items.flatMap((item) => ("label" in item ? [item.label] : []));

test("one page: open, duplicate, what other plugins add, then trash", () => {
  expect(labels(rowMenuItems(1, [{ id: "plugin:tree:fav", label: "Add to favorites" }]))).toEqual([
    "Open",
    "Open as full page",
    "Open in new tab",
    "Duplicate",
    "Add to favorites",
    "Move to trash",
  ]);
});

test("several pages: counted, and too many to duplicate at once", () => {
  expect(labels(rowMenuItems(3))).toEqual([
    "Open 3 in new tabs",
    "Duplicate 3 pages",
    "Move 3 pages to trash",
  ]);
  const duplicate = rowMenuItems(1001).find((item) => item.id === "duplicate");
  expect(duplicate && "disabled" in duplicate && duplicate.disabled).toBe(true);
});

const view = { id: "v", name: "List", type: "list", config: {} } as unknown as DatabaseView;

function List() {
  const menu = useRowMenu();
  return (
    <div {...rowMenuHandlers(menu.open)}>
      <a href="#a" data-menu-row="a" data-menu-title="Alpha">
        Alpha
      </a>
      <div data-menu-row="b" data-menu-title="Beta">
        <input aria-label="Note" />
      </div>
      {menu.element}
    </div>
  );
}

function setup() {
  const execute = mock(async (_name: string, _input: unknown, _options?: unknown) => ({}));
  const openDoc = mock((_id: string, _options?: unknown) => {});
  const states = new Map<string, LiveState<unknown>>();
  const live = (name: string) => {
    if (!states.has(name)) states.set(name, { data: [], isLoading: false, error: undefined });
    return { key: name, getSnapshot: () => states.get(name)!, subscribe: () => () => {} };
  };
  const backend = { info: { mode: "local" }, live, execute } as unknown as Backend;
  const storage = { get: () => null, set: () => {}, subscribe: () => () => {} };
  const host = {
    app: { storage, historyScope: () => "app", openDoc, modeFor: () => "tab", notify: () => {} },
    contributions: { list: () => NONE, subscribe: () => () => {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ViewProvider
          definition={
            {
              database: { id: "db", config: {} },
              properties: [],
              views: [view],
            } as unknown as DatabaseDefinition
          }
          savedView={view}
          view={view}
          overlay={{}}
          overlayKey="overlay:v"
          params={{ databaseId: "db" }}
          compact={false}
          fullWidth={false}
        >
          <List />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
  return { execute, openDoc };
}

test("right-click on a page opens its menu, and its items run the operations", async () => {
  const { execute, openDoc } = setup();
  fireEvent.contextMenu(screen.getByText("Alpha"));
  expect(await screen.findByRole("menu", { name: "Actions for Alpha" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Open in new tab" }));
  expect(openDoc).toHaveBeenCalledWith("a", { mode: "tab" });

  fireEvent.contextMenu(screen.getByText("Alpha"));
  await act(async () => {
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to trash" }));
  });
  expect(execute).toHaveBeenCalledWith(
    "database.deleteRows",
    { databaseId: "db", rowIds: ["a"] },
    expect.objectContaining({ label: "Delete page" }),
  );
});

test("the menu key opens it; a text field keeps the browser's menu", async () => {
  setup();
  const event = fireEvent.contextMenu(screen.getByLabelText("Note"));
  expect(event).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.keyDown(screen.getByText("Alpha"), { key: "F10", shiftKey: true });
  expect(await screen.findByRole("menu", { name: "Actions for Alpha" })).toBeTruthy();
});
