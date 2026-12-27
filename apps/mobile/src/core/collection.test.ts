import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewConfigInput,
} from "@lydie/contract";
import type { Runtime } from "@lydie/runtime";
import { queryDefinition } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import {
  createCollectionList,
  createRow,
  listParams,
  listProperties,
  moveRow,
  setValues,
} from "./collection";
import type { CollectionList } from "./collection";
import { rowValues } from "./collection-row";
import { createLiveCache } from "./live-cache";
import type { LiveCache } from "./live-cache";
import { openLocalWorkspace } from "./local-workspace";

let dir: string;
let store: Store;
let runtime: Runtime;
let live: LiveCache;
let tasks: DatabaseDefinition;
let status: DatabaseProperty;
let points: DatabaseProperty;

const definition = async () => (await queryDefinition(store, tasks.database.id))[0]!;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime as unknown as Runtime;
  live = createLiveCache(store);
  const { ops } = runtime;
  const { workspaceId } = workspace;
  tasks = await ops.database.create({ workspaceId, title: "Tasks" });
  const databaseId = tasks.database.id;
  status = await ops.database.addProperty({
    databaseId,
    name: "Status",
    type: "select",
    config: {
      options: [
        { name: "Todo", color: "red" },
        { name: "Doing", color: "blue" },
        { name: "Done", color: "green" },
      ],
    },
  });
  points = await ops.database.addProperty({ databaseId, name: "Points", type: "number" });
});

afterEach(async () => {
  live.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (title: string, option: string, value: number) =>
  runtime.ops.database.createRow({
    databaseId: tasks.database.id,
    title,
    values: { [status.id]: option, [points.id]: value },
  });

const addView = (config: Partial<ViewConfigInput>) =>
  runtime.ops.database.createView({
    databaseId: tasks.database.id,
    name: "Mine",
    type: "table",
    config: config as ViewConfigInput,
  });

// The list as someone reads it: a group as "# name", a row by its title, "…" until it is read.
const lines = (list: CollectionList) => {
  const { items, rowAt } = list.getSnapshot();
  return items.map((item) =>
    item.kind === "group" ? `# ${item.group.key}` : (rowAt(item.position)?.title ?? "…"),
  );
};

const asking = { me: "local", today: "2027-01-05" };

async function openList(view: DatabaseView) {
  const list = createCollectionList(live);
  const off = list.subscribe(() => {});
  list.ask(listParams(await definition(), view, asking));
  await until(() => !list.getSnapshot().isLoading);
  return { list, off };
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("a collection turned back into a page is one no longer", async () => {
  const entry = live.definition(tasks.database.id);
  const off = entry.subscribe(() => {});
  await until(() => entry.getSnapshot().data.length === 1);
  await runtime.ops.database.delete({ id: tasks.database.id });
  await until(() => entry.getSnapshot().data.length === 0);
  off();
});

test("a view's filter, sort and groups, without the templates, following changes", async () => {
  await add("Paint", "Todo", 1);
  const plan = await add("Plan", "Doing", 5);
  await add("Buy", "Todo", 3);
  await add("Idea", "Todo", 0);
  const template = await add("Template", "Todo", 9);
  await runtime.ops.database.update({ id: tasks.database.id, templateIds: [template.id] });
  const view = await addView({
    filter: { type: "condition", propertyId: points.id, op: "gt", value: 0 },
    sorts: [{ propertyId: points.id, direction: "desc" }],
    groupBy: { propertyId: status.id },
  });
  const { list, off } = await openList(view);
  // No page is done, and an empty group is only noise in a list.
  expect(lines(list)).toEqual(["# Todo", "Buy", "Paint", "# Doing", "Plan"]);

  await setValues({ runtime }, tasks.database.id, [plan.id], { [status.id]: "Done" });
  await until(() => lines(list).includes("# Done"));
  expect(lines(list)).toEqual(["# Todo", "Buy", "Paint", "# Done", "Plan"]);

  const moving = (await store.queryView({ databaseId: tasks.database.id })).rows.find(
    (row) => row.id === plan.id,
  )!;
  await moveRow(
    { runtime },
    await definition(),
    { view, edited: false },
    {
      row: moving,
      group: "Todo",
    },
  );
  await until(() => !lines(list).includes("# Done"));
  expect(lines(list)).toEqual(["# Todo", "Plan", "Buy", "Paint"]);

  list.toggle("Todo");
  expect(lines(list)).toEqual(["# Todo"]);
  off();
});

test("clearing a value takes it off the row", async () => {
  const row = await add("Paint", "Todo", 1);
  await setValues({ runtime }, tasks.database.id, [row.id], {
    [status.id]: null,
    [points.id]: 2,
  });
  expect((await store.getDoc(row.id))?.document.properties).toEqual({ Points: 2 });
});

test("a long view is read around what is on screen", async () => {
  await runtime.ops.database.writeRows({
    databaseId: tasks.database.id,
    rows: Array.from({ length: 900 }, (_, i) => ({ title: `Row ${i}`, values: { Points: i } })),
  });
  const view = await addView({ sorts: [{ propertyId: points.id, direction: "asc" }] });
  const { list, off } = await openList(view);
  expect(list.getSnapshot().items).toHaveLength(900);
  expect(lines(list)[0]).toBe("Row 0");
  expect(lines(list)[700]).toBe("…");

  list.show(700, 712);
  await until(() => lines(list)[700] === "Row 700");
  expect(lines(list)[711]).toBe("Row 711");
  expect(lines(list)[0]).toBe("…");
  off();
});

test("a view sorted by a formula", async () => {
  await add("Small", "Todo", 1);
  await add("Large", "Todo", 5);
  await add("Middle", "Todo", 3);
  const left = await runtime.ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Left",
    type: "formula",
    config: { expression: "10 - Points" },
  });
  const view = await addView({ sorts: [{ propertyId: left.id, direction: "asc" }] });
  const { list, off } = await openList(view);
  expect(lines(list)).toEqual(["Large", "Middle", "Small"]);
  expect(list.getSnapshot().rowAt(0)?.computed[left.id]).toBe(5);
  off();
});

test("a search narrows the list by title and id without blanking it, and the filter still holds", async () => {
  const id = await runtime.ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "ID",
    type: "uniqueId",
    config: { prefix: "T" },
  });
  await add("Paint the door", "Todo", 1);
  await add("Buy paint", "Todo", 2);
  await add("Paint the car", "Done", 3);
  const view = await addView({
    filter: { type: "condition", propertyId: status.id, op: "eq", value: "Todo" },
    sorts: [{ propertyId: id.id, direction: "asc" }],
  });
  const { list, off } = await openList(view);
  const seen: string[][] = [];
  const watch = list.subscribe(() => seen.push(lines(list)));
  const search = async (text: string) =>
    list.ask(listParams(await definition(), view, asking, text));
  await search("the door");
  await until(() => lines(list).length === 1);
  expect(lines(list)).toEqual(["Paint the door"]);
  await search("T-2");
  await until(() => lines(list)[0] === "Buy paint");
  expect(lines(list)).toEqual(["Buy paint"]);
  await search("");
  await until(() => lines(list).length === 2);
  expect(seen).not.toContainEqual([]);
  watch();
  off();
});

test("a filter on today follows the day it is asked with", async () => {
  const databaseId = tasks.database.id;
  const due = await runtime.ops.database.addProperty({ databaseId, name: "Due", type: "date" });
  for (const day of ["2027-01-05", "2027-01-06"])
    await runtime.ops.database.createRow({ databaseId, title: day, values: { [due.id]: day } });
  const view = await addView({
    filter: { type: "condition", propertyId: due.id, op: "eq", value: { relative: "today" } },
  });
  const { list, off } = await openList(view);
  expect(lines(list)).toEqual(["2027-01-05"]);
  list.ask(listParams(await definition(), view, { ...asking, today: "2027-01-06" }));
  await until(() => lines(list)[0] === "2027-01-06");
  expect(lines(list)).toEqual(["2027-01-06"]);
  off();
});

test("a new row lands in the view it was made in, from the default template", async () => {
  const template = await add("Template", "Done", 8);
  await runtime.ops.doc.updateBody({ id: template.id, markdown: "Steps\n" });
  await runtime.ops.database.update({
    id: tasks.database.id,
    templateIds: [template.id],
    defaultTemplateId: template.id,
  });
  const view = await addView({
    filter: { type: "condition", propertyId: status.id, op: "eq", value: "Doing" },
  });
  const { list, off } = await openList(view);

  const { id, created } = createRow({ store, runtime, hosted: null }, await definition(), {
    view,
  });
  await created;
  await until(() => lines(list).length === 1);
  const made = await store.getDoc(id);
  expect(made?.document.properties).toEqual({ Status: "Doing", Points: 8 });
  expect(made?.body?.markdown).toBe("Steps\n");

  const grouped = await addView({ groupBy: { propertyId: status.id } });
  const inGroup = createRow({ store, runtime, hosted: null }, await definition(), {
    view: grouped,
    group: "Todo",
  });
  await inGroup.created;
  expect((await store.getDoc(inGroup.id))?.document.properties.Status).toBe("Todo");

  // A template in the trash is a default no more.
  await runtime.ops.doc.delete({ id: template.id });
  const plain = createRow({ store, runtime, hosted: null }, await definition(), {
    view,
  });
  await plain.created;
  expect((await store.getDoc(plain.id))?.document.properties).toEqual({ Status: "Doing" });
  off();
});

test("a row's second line says its values, but not the group's again", async () => {
  const databaseId = tasks.database.id;
  const add = runtime.ops.database.addProperty;
  const done = await add({ databaseId, name: "Paid", type: "checkbox" });
  const owner = await add({ databaseId, name: "Owner", type: "person" });
  const parent = await add({
    databaseId,
    name: "Parent",
    type: "relation",
    config: { relation: { databaseId } },
  });
  const share = await add({
    databaseId,
    name: "Share",
    type: "number",
    config: { numberFormat: "percent" },
  });
  const house = await runtime.ops.database.createRow({ databaseId, title: "House" });
  const row = await runtime.ops.database.createRow({
    databaseId,
    title: "Paint",
    values: {
      [status.id]: "Todo",
      [done.id]: true,
      [owner.id]: ["u1", "gone"],
      [parent.id]: [house.id],
      [share.id]: 0.25,
    },
  });
  const found = (await store.queryView({ databaseId })).rows.find((r) => r.id === row.id)!;
  const texts = async (config: Partial<ViewConfigInput>) =>
    rowValues(
      listProperties(await definition(), await addView(config)),
      found,
      new Map([["u1", "Ada"]]),
    ).map((value) => [value.text, value.color]);

  const rest = [
    ["✓ Paid", undefined],
    ["Ada", undefined],
    ["House", undefined],
    ["25%", undefined],
  ];
  expect(await texts({})).toEqual([["Todo", "red"], ...rest]);
  expect(await texts({ groupBy: { propertyId: status.id } })).toEqual(rest);
  expect(await texts({ columns: [{ propertyId: owner.id, visible: false }] })).not.toContainEqual([
    "Ada",
    undefined,
  ]);
});

test("a card moves in the grouping the person sees, to the place it was put", async () => {
  await add("First", "Todo", 1);
  const second = await add("Second", "Todo", 2);
  const mine = await add("Mine", "Doing", 2);
  // Saved without groups; the person groups by points.
  const saved = await addView({});
  const view = {
    ...saved,
    config: { ...saved.config, groupBy: { propertyId: points.id, direction: "asc" as const } },
  };
  const row = async () =>
    (await store.queryView({ databaseId: tasks.database.id })).rows.find((r) => r.id === mine.id)!;
  await moveRow(
    { runtime },
    await definition(),
    { view, edited: true },
    {
      row: await row(),
      group: "1",
      from: "2",
      beforeId: second.id,
    },
  );
  expect((await row()).properties).toEqual({ Status: "Doing", Points: 1 });
  const { list, off } = await openList(view);
  expect(lines(list)).toEqual(["# 1", "First", "Mine", "# 2", "Second"]);
  await moveRow(
    { runtime },
    await definition(),
    { view, edited: true },
    {
      row: await row(),
      group: null,
      from: "1",
    },
  );
  expect((await row()).properties).toEqual({ Status: "Doing" });
  off();
});
