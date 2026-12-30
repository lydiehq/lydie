import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import type { ClipRule } from "@lydie/plugin-api/databases";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ClipsDialog } from "./ClipsDialog.tsx";

afterEach(cleanup);

type Call = { transaction: number; operation: string; input: unknown };

const people = { id: "p1", key: "People", name: "People", type: "text", config: {} };

function show(here: ClipRule[], recipes: ClipRule[] = []) {
  const definitions = [
    { id: "db", title: "Reading", createdAt: "2026-01-01", clips: here, properties: [people] },
    { id: "other", title: "Recipes", createdAt: "2026-01-02", clips: recipes, properties: [] },
  ].map(({ properties, clips, ...database }) => ({
    database: { ...database, config: { clips } },
    properties,
    views: [],
  }));
  const databases = definitions.map((d) => d.database);
  const states: Record<string, LiveState<unknown>> = {
    "database.get": { data: [definitions[0]], isLoading: false, error: undefined },
    "database.list": { data: databases, isLoading: false, error: undefined },
  };
  const calls: Call[] = [];
  let transaction = 0;
  const record = (operation: string) => async (input: unknown) => {
    calls.push({ transaction, operation, input });
  };
  const tx = {
    database: {
      get: async ({ id }: { id: string }) => definitions.find((d) => d.database.id === id),
      list: async () => ({ databases }),
      update: record("database.update"),
      changeSchema: record("database.changeSchema"),
    },
  };
  const backend = {
    info: { mode: "local", workspaceId: "ws" },
    live: (name: string) => ({
      key: name,
      getSnapshot: () => states[name],
      subscribe: () => () => {},
    }),
    transaction: (_label: string, fn: (ops: typeof tx) => Promise<unknown>) => {
      transaction++;
      return fn(tx);
    },
  } as unknown as Backend;
  const host = { app: { historyScope: () => "app" } } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ClipsDialog close={() => {}} props={{ databaseId: "db" }} />
      </HostProvider>
    </BackendProvider>,
  );
  return calls;
}

test("turning a type on adds it to the collection's clips", async () => {
  const calls = show([{ type: "video" }]);
  fireEvent.click(screen.getByRole("switch", { name: "Articles" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.update",
        input: { id: "db", clips: [{ type: "video" }, { type: "article" }] },
      },
    ]),
  );
});

test("turning on a type another collection takes turns it off there, in one step", async () => {
  const calls = show([], [{ type: "recipe" }, { type: "post" }]);
  const row = within(screen.getByRole("region", { name: "Recipes" }));
  expect(row.getByText("Now in Recipes")).toBeTruthy();
  fireEvent.click(row.getByRole("switch"));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.update",
        input: { id: "other", clips: [{ type: "post" }] },
      },
      {
        transaction: 1,
        operation: "database.update",
        input: { id: "db", clips: [{ type: "recipe" }] },
      },
    ]),
  );
});

test("a field goes to the property chosen for it", async () => {
  const calls = show([{ type: "recipe" }]);
  fireEvent.click(screen.getByRole("button", { name: /Servings/ }));
  fireEvent.click(await screen.findByRole("option", { name: "People" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.update",
        input: { id: "db", clips: [{ type: "recipe", fields: { Servings: "p1" } }] },
      },
    ]),
  );
});

test("the fields without a property get one each, in one operation", async () => {
  const calls = show([{ type: "video", fields: { Site: "p1", Author: null } }]);
  fireEvent.click(screen.getByRole("button", { name: "Add 3 properties" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.changeSchema",
        input: {
          databaseId: "db",
          add: [
            { name: "Link", type: "url" },
            { name: "Published", type: "date" },
            { name: "Duration", type: "text" },
          ],
        },
      },
    ]),
  );
});
