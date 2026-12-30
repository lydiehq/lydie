import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ViewConfigInput } from "@lydie/contract";
import { itemsOf } from "@lydie/contract/screens";
import type { BodyOf, CollectionEffect, CollectionScreen } from "@lydie/contract/screens";
import { createLiveCache } from "@lydie/store";
import type { LiveCache, Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import {
  changeView,
  createCollectionContext,
  openCollection,
  openLocalWorkspace,
} from "../../src/index.ts";
import type { LocalWorkspace } from "../../src/index.ts";

// What the recordings of @lydie/contract/screens do not reach: a device's own live queries, which
// close after a while and are shared, and its context.
let dir: string;
let store: Store;
let runtime: LocalWorkspace["runtime"];
let live: LiveCache;
let databaseId: string;
let statusId: string;
let table: string;
let screen: CollectionScreen;
let off: () => void;
let effects: CollectionEffect[];
const today = "2027-01-05";
const who = { me: "local", today, names: new Map(), canEdit: true, hosted: false };
const context = createCollectionContext(who);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime;
  live = createLiveCache(store, 20);
  const { ops } = runtime;
  const made = await ops.database.create({ workspaceId: workspace.workspaceId, title: "Tasks" });
  databaseId = made.database.id;
  table = made.views[0]!.id;
  const status = await ops.database.addProperty({
    databaseId,
    name: "Status",
    type: "select",
    config: { options: [{ name: "Todo" }, { name: "Doing" }] },
  });
  statusId = status.id;
  for (const [title, value] of [
    ["Paint", "Todo"],
    ["Plan", "Doing"],
    ["Buy", "Todo"],
  ] as const)
    await ops.database.createRow({ databaseId, title, values: { [status.id]: value } });
  effects = [];
  screen = openCollection({ store, runtime, live, hosted: null }, databaseId, context);
  screen.onEffect((effect) => effects.push(effect));
  off = screen.subscribe(() => {});
});

afterEach(async () => {
  off();
  screen.close();
  context.set(who);
  live.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const addView = (type: "board" | "list", config: Partial<ViewConfigInput>) =>
  runtime.ops.database.createView({
    databaseId,
    name: "Mine",
    type,
    config: config as ViewConfigInput,
  });
const body = <K extends "table" | "list" | "board">(kind: K): BodyOf<K> | null =>
  screen.state.body.kind === kind ? (screen.state.body as BodyOf<K>) : null;
const lines = () => {
  const shown = body("table") ?? body("list");
  if (!shown) return [];
  const titles = new Map(shown.rows.map((row) => [row.position, row.title]));
  return itemsOf(shown).map((item) =>
    item.kind === "group" ? `# ${item.section.id}` : (titles.get(item.position) ?? null),
  );
};
const cards = () =>
  body("board")?.columns.map((c) => [c.label, ...c.cards.map((card) => card.title)]);
const shows = (expected: string[]) =>
  until(() => JSON.stringify(lines()) === JSON.stringify(expected));

test("a screen left and come back to follows its collection again", async () => {
  await shows(["Paint", "Plan", "Buy"]);
  off();
  // Its queries have closed by the time the page changes.
  await new Promise((resolve) => setTimeout(resolve, 60));
  await runtime.ops.database.createRow({ databaseId, title: "Sand" });
  off = screen.subscribe(() => {});
  await shows(["Paint", "Plan", "Buy", "Sand"]);
});

test("a sheet over the screen and the screen show the same view", async () => {
  await shows(["Paint", "Plan", "Buy"]);
  const open = { collection: databaseId, view: screen.state.view! };
  changeView({ store, live }, open, {
    filter: { type: "condition", propertyId: statusId, op: "eq", value: "Todo" },
  });
  await shows(["Paint", "Buy"]);
  expect(screen.state.edited).toBe(true);
});

test("a card lands where it was put, in columns read from the phone's database", async () => {
  const board = await addView("board", { groupBy: { propertyId: statusId } });
  await until(() => screen.state.views.length === 2);
  screen.dispatch({ type: "openView", view: board.id });
  await until(
    () =>
      JSON.stringify(cards()) ===
      JSON.stringify([
        ["Todo", "Paint", "Buy"],
        ["Doing", "Plan"],
      ]),
  );
  const buy = body("board")!.columns[0]!.cards[1]!.id;
  screen.dispatch({ type: "dropCard", card: buy, from: '"Todo"', to: '"Doing"', index: 0 });
  expect(cards()).toEqual([
    ["Todo", "Paint"],
    ["Doing", "Buy", "Plan"],
  ]);
  const values = async () => (await store.getDoc(buy))?.document.properties;
  await until(() => body("board")!.columns[1]!.count === 2);
  expect(await values()).toEqual({ Status: "Doing" });
});

test("what only a reader changes is who may do what", async () => {
  await shows(["Paint", "Plan", "Buy"]);
  const { body: before } = screen.state;
  context.set({ ...who, names: new Map() });
  expect(screen.state.body).toBe(before);
  context.set({ ...who, canEdit: false });
  expect(screen.state.canAdd).toBe(false);
  screen.dispatch({ type: "newPage" });
  expect(effects).toEqual([]);
});

test("of a long view, the State has those near the screen", async () => {
  await runtime.ops.database.writeRows({
    databaseId,
    rows: Array.from({ length: 400 }, (_, i) => ({ title: `Row ${i}` })),
  });
  await until(() => body("table")?.total === 403);
  expect(body("table")!.rows).toHaveLength(50);
  screen.dispatch({ type: "showItems", start: 303, end: 315 });
  await until(() => lines()[303] === "Row 300");
  expect(body("table")!.rows.length).toBeLessThanOrEqual(75);
  expect(JSON.stringify(screen.state).length).toBeLessThan(40_000);
  expect(screen.state.view).toBe(table);
}, 30_000);
