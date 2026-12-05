// The toolbar's "New": its menu follows the collection's templates, and a sheet has none.
import { afterEach, expect, mock, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import type { DatabaseDefinition, DatabaseView } from "@lydie/plugin-api/databases";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ViewProvider } from "./context.tsx";
import { NewButton } from "./NewButton.tsx";

afterEach(cleanup);

const view = { id: "v", name: "Table", type: "table", config: {} } as unknown as DatabaseView;

function show(config: object, templates: { id: string; title: string }[]) {
  const states = new Map<string, LiveState<unknown>>();
  const live = (name: string) => {
    const data =
      name === "database.templates"
        ? templates
        : name === "doc.get"
          ? [{ document: { id: "db", title: "Tasks" }, body: null }]
          : [];
    if (!states.has(name)) states.set(name, { data, isLoading: false, error: undefined });
    return { key: name, getSnapshot: () => states.get(name)!, subscribe: () => () => {} };
  };
  const backend = { info: { mode: "local" }, live, ops: {} } as unknown as Backend;
  const storage = { get: () => null, set: () => {}, subscribe: () => () => {} };
  const host = {
    app: { storage, historyScope: () => "app" },
    useContributions: () => [],
  } as unknown as HostBridge;
  const onNew = mock((_templateId?: string | null) => {});
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ViewProvider
          definition={
            {
              database: { id: "db", config },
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
          <NewButton onNew={onNew} />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
  return onNew;
}

test("the main part makes a page, the menu one from a template or an empty one", () => {
  const onNew = show({ templateIds: ["t"], defaultTemplateId: "t" }, [
    { id: "t", title: "Bug report" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  expect(onNew).toHaveBeenLastCalledWith();
  fireEvent.click(screen.getByRole("button", { name: "Templates" }));
  expect(screen.getByText("Templates for Tasks")).toBeTruthy();
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
    "Empty page",
    "Bug reportDefault",
    "New template",
    "Edit templates…",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: /Bug report/ }));
  expect(onNew).toHaveBeenLastCalledWith("t");
  fireEvent.click(screen.getByRole("button", { name: "Templates" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Empty page" }));
  expect(onNew).toHaveBeenLastCalledWith(null);
});

test("without templates the menu only makes one; a sheet has no menu", () => {
  show({ templateIds: [] }, []);
  fireEvent.click(screen.getByRole("button", { name: "Templates" }));
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["New template"]);
  cleanup();
  show({ templateIds: [], rows: "records" }, []);
  expect(screen.queryByRole("button", { name: "Templates" })).toBeNull();
});
