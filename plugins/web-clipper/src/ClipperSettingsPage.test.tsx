import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import type { ClipRule } from "@lydie/plugin-api/databases";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ClipperSettingsPage } from "./ClipperSettingsPage.tsx";

afterEach(cleanup);

type Call = { transaction: number; operation: string; input: unknown };

const people = { id: "p1", key: "People", name: "People", type: "text", config: {} };

function show(clips: { reading?: ClipRule[]; cooking?: ClipRule[] }, failure?: Error) {
  const collection = (id: string, title: string, createdAt: string, rules: ClipRule[] = []) => ({
    database: { id, title, parentId: null, createdAt, config: { clips: rules } },
    properties: [people],
    views: [],
  });
  const definitions = [
    collection("inbox-id", "Inbox", "2026-01-01"),
    collection("reading", "Reading", "2026-01-02", clips.reading),
    collection("cooking", "Cooking", "2026-01-03", clips.cooking),
  ];
  const byId = (id: string) => definitions.find((d) => d.database.id === id);
  const list = () => definitions.map((d) => d.database);
  const states = new Map<string, LiveState<unknown>>();
  const live = (name: string, params: { id?: string }) => {
    const key = `${name}:${params.id ?? ""}`;
    if (!states.has(key)) {
      const data = name === "database.get" ? [byId(params.id!)] : list();
      states.set(key, { data, isLoading: false, error: undefined });
    }
    return { key, getSnapshot: () => states.get(key), subscribe: () => () => {} };
  };
  const calls: Call[] = [];
  const notices: unknown[] = [];
  let transaction = 0;
  const record = (operation: string) => async (input: unknown) => {
    calls.push({ transaction, operation, input });
  };
  const tx = {
    database: {
      get: async ({ id }: { id: string }) => byId(id),
      list: async () => ({ databases: list() }),
      create: async (input: { title: string }) => {
        await record("database.create")(input);
        const made = collection("new-id", input.title, "2026-02-01");
        definitions.push(made);
        return made;
      },
      update: record("database.update"),
      changeSchema: record("database.changeSchema"),
    },
  };
  const backend = {
    info: { mode: "local", workspaceId: "ws" },
    live,
    query: async (name: string) => (name === "database.list" ? list() : []),
    transaction: async (_label: string, fn: (ops: typeof tx) => Promise<unknown>) => {
      if (failure) throw failure;
      transaction++;
      return fn(tx);
    },
  } as unknown as Backend;
  const app = { historyScope: () => "app", notify: (notice: unknown) => notices.push(notice) };
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={{ app } as unknown as HostBridge}>
        <ClipperSettingsPage />
      </HostProvider>
    </BackendProvider>,
  );
  return { calls, notices };
}

const update = (id: string, clips: ClipRule[] | null) => ({
  transaction: 1,
  operation: "database.update",
  input: { id, clips },
});

async function sendRecipesTo(name: string) {
  fireEvent.click(screen.getByRole("button", { name: /Recipes land in/ }));
  fireEvent.click(await screen.findByRole("option", { name }));
}

test("choosing a collection sends the type there and takes it from the other, in one step", async () => {
  const { calls } = show({ reading: [{ type: "recipe" }, { type: "post" }] });
  await sendRecipesTo("Cooking");
  await waitFor(() =>
    expect(calls).toEqual([
      update("reading", [{ type: "post" }]),
      update("cooking", [{ type: "recipe" }]),
    ]),
  );
  // Opens the first menu of the file: 5.5 s where every package's tests run at once.
}, 20_000);

test("choosing the inbox leaves no collection taking the type", async () => {
  const { calls } = show({ reading: [{ type: "recipe" }], cooking: [{ type: "recipe" }] });
  await sendRecipesTo("Inbox");
  await waitFor(() => expect(calls).toEqual([update("reading", null), update("cooking", null)]));
});

test("the inbox's own collection is not offered beside the inbox", async () => {
  show({});
  fireEvent.click(screen.getByRole("button", { name: /Recipes land in/ }));
  await screen.findByRole("option", { name: "Inbox" });
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
    "Inbox",
    "Cooking",
    "Reading",
    "New collection",
  ]);
});

test("a new collection gets a property per field and the type, in one step", async () => {
  const { calls } = show({ reading: [{ type: "video" }] });
  fireEvent.click(screen.getByRole("button", { name: /Videos land in/ }));
  fireEvent.click(await screen.findByRole("option", { name: "New collection" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.create",
        input: { workspaceId: "ws", parentId: null, title: "Videos" },
      },
      {
        transaction: 1,
        operation: "database.changeSchema",
        input: {
          databaseId: "new-id",
          add: [
            { name: "Link", type: "url" },
            { name: "Site", type: "text" },
            { name: "Author", type: "text" },
            { name: "Published", type: "date" },
            { name: "Duration", type: "text" },
          ],
        },
      },
      update("reading", null),
      update("new-id", [{ type: "video" }]),
    ]),
  );
});

test("a type in a collection sums up its fields and shows them when asked", () => {
  show({ cooking: [{ type: "recipe", fields: { Servings: "p1", Author: null } }] });
  expect(screen.getByText("1 of 12 fields fill a property")).toBeTruthy();
  const toggle = screen.getByRole("button", { name: "Match fields for recipes" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("group", { name: "Fields of recipes" })).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("group", { name: "Fields of recipes" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Servings goes to: People" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Author goes to: Left out" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Site goes to: On the page" })).toBeTruthy();
});

test("a field goes to the property chosen for it", async () => {
  const { calls } = show({ cooking: [{ type: "recipe" }] });
  fireEvent.click(screen.getByRole("button", { name: "Match fields for recipes" }));
  fireEvent.click(screen.getByRole("button", { name: /Servings goes to/ }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "People" }));
  await waitFor(() =>
    expect(calls).toEqual([update("cooking", [{ type: "recipe", fields: { Servings: "p1" } }])]),
  );
});

test("the fields without a property get one each, in one operation", async () => {
  const { calls } = show({ cooking: [{ type: "video", fields: { Site: "p1", Author: null } }] });
  fireEvent.click(screen.getByRole("button", { name: "Match fields for videos" }));
  fireEvent.click(screen.getByRole("button", { name: "Add 3 properties" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        transaction: 1,
        operation: "database.changeSchema",
        input: {
          databaseId: "cooking",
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

test("a change that fails says so", async () => {
  const { notices } = show({}, new Error("You cannot edit this collection"));
  await sendRecipesTo("Cooking");
  await waitFor(() =>
    expect(notices).toEqual([
      {
        title: "Could not change where recipes land",
        description: "You cannot edit this collection",
        kind: "error",
      },
    ]),
  );
});
