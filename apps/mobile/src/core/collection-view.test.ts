import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DatabaseProperty, DatabaseView, FilterNode } from "@lydie/contract";
import type { Runtime } from "@lydie/runtime";
import { queryDefinition } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { createRow, listParams, openView } from "./collection";
import { createViewChoices, rememberedView, saveForEveryone, shownView } from "./collection-view";
import { openLocalWorkspace } from "./local-workspace";

let dir: string;
let store: Store;
let runtime: Runtime;
let databaseId: string;
let status: DatabaseProperty;
let points: DatabaseProperty;

const definition = async () => (await queryDefinition(store, databaseId))[0]!;
const saved = async () => (await definition()).views[0]!;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime as unknown as Runtime;
  const { ops } = runtime;
  databaseId = (await ops.database.create({ workspaceId: workspace.workspaceId, title: "Tasks" }))
    .database.id;
  status = await ops.database.addProperty({
    databaseId,
    name: "Status",
    type: "select",
    config: { options: [{ name: "Todo" }, { name: "Done" }] },
  });
  points = await ops.database.addProperty({ databaseId, name: "Points", type: "number" });
  await ops.database.writeRows({
    databaseId,
    rows: [
      { title: "A", values: { Status: "Todo", Points: 1 } },
      { title: "B", values: { Status: "Done", Points: 2 } },
      { title: "C", values: { Status: "Todo", Points: 3 } },
    ],
  });
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const is = (value: string): FilterNode => ({
  type: "condition",
  propertyId: status.id,
  op: "eq",
  value,
});

async function until(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const titles = async (view: DatabaseView) => {
  const asking = { me: "local", today: "2027-01-05" };
  const { rows } = await store.queryView(listParams(await definition(), view, asking));
  return rows.map((row) => row.title);
};

const personalOf = async (choices: ReturnType<typeof createViewChoices>, view: DatabaseView) => {
  await choices.load(databaseId);
  return choices.get(databaseId)?.personal[view.id];
};

test("the view last open is remembered, until it is deleted", async () => {
  const second = await runtime.ops.database.createView({ databaseId, name: "Mine", type: "list" });
  const opened = async () => {
    const choices = createViewChoices(store);
    await choices.load(databaseId);
    return openView(await definition(), choices.get(databaseId)!.viewId)?.name;
  };
  expect(await opened()).toBe("Table");
  createViewChoices(store).choose(databaseId, second.id);
  await until(async () => (await rememberedView(store, databaseId)) === second.id);
  expect(await opened()).toBe("Mine");
  await runtime.ops.database.deleteView({ id: second.id });
  expect(await opened()).toBe("Table");
});

test("a filter and sort of one's own narrow the view, last, and leave the saved one alone", async () => {
  await runtime.ops.database.updateView({
    id: (await saved()).id,
    config: { filter: is("Done"), sorts: [{ propertyId: points.id, direction: "asc" }] },
  });
  const view = await saved();
  expect(await titles(view)).toEqual(["B"]);

  const choices = createViewChoices(store);
  await choices.load(databaseId);
  choices.change(view, { filter: is("Todo") });
  choices.change(view, { sorts: [{ propertyId: points.id, direction: "desc" }] });
  const shown = shownView(view, await personalOf(choices, view));
  expect(shown.edited).toBe(true);
  expect(await titles(shown.view)).toEqual(["C", "A"]);
  // The saved filter can be taken off too.
  choices.change(view, { filter: null });
  expect(await titles(shownView(view, await personalOf(choices, view)).view)).toEqual([
    "C",
    "B",
    "A",
  ]);
  expect((await saved()).config.filter).toEqual(is("Done"));

  // The next launch.
  await until(async () => (await personalOf(createViewChoices(store), view))?.filter === null);

  choices.change(view, null);
  expect(shownView(view, await personalOf(choices, view))).toEqual({ view, edited: false });
});

test("saved for everyone, a change is nobody's own, and a later one of someone else shows", async () => {
  const before = await saved();
  const choices = createViewChoices(store);
  await choices.load(databaseId);
  choices.change(before, { filter: is("Todo") });
  await saveForEveryone(
    { runtime },
    before,
    shownView(before, await personalOf(choices, before)).view,
  );
  // Until the saved view is here, what the person sees does not change.
  expect(shownView(before, await personalOf(choices, before)).edited).toBe(true);
  const after = await saved();
  choices.settle(after);
  expect(await personalOf(choices, after)).toBeUndefined();

  await runtime.ops.database.updateView({ id: after.id, config: { filter: is("Done") } });
  const theirs = await saved();
  expect(await titles(shownView(theirs, await personalOf(choices, theirs)).view)).toEqual(["B"]);
});

test("saving writes only what was changed, over what someone else changed meanwhile", async () => {
  const before = await saved();
  const columns = [{ propertyId: points.id, visible: false }];
  const { view } = shownView(before, {
    columns,
    groupBy: { propertyId: status.id, direction: "asc" },
  });
  await runtime.ops.database.updateView({ id: before.id, config: { filter: is("Done") } });
  await saveForEveryone({ runtime }, before, view);
  expect((await saved()).config).toMatchObject({
    columns,
    groupBy: { propertyId: status.id },
    filter: is("Done"),
  });
});

test("changes that no longer read are left out", async () => {
  const view = await saved();
  const kept = { [view.id]: { filter: { type: "gone" }, sorts: [{ propertyId: points.id }] } };
  await store.layouts.save(`collection-view-changes:${databaseId}`, kept);
  expect(await personalOf(createViewChoices(store), view)).toEqual({
    sorts: [{ propertyId: points.id, direction: "asc" }],
  });
});

test("what was kept under the phone's own name is taken over once", async () => {
  const view = await saved();
  const sorts = [{ propertyId: points.id, direction: "desc" as const }];
  await store.layouts.save(`mobile-view:${databaseId}`, view.id);
  await store.layouts.save(`mobile-view-changes:${databaseId}`, { [view.id]: { sorts } });
  expect(await personalOf(createViewChoices(store), view)).toEqual({ sorts });
  expect(await rememberedView(store, databaseId)).toBe(view.id);
  expect(await store.layouts.load(`mobile-view:${databaseId}`)).toBeNull();
  // Reset since: what was kept before must not come back.
  await store.layouts.save(`collection-view-changes:${databaseId}`, {});
  expect(await personalOf(createViewChoices(store), view)).toBeUndefined();
});

test("a page made under a filter of one's own is in it, not in the saved one", async () => {
  await runtime.ops.database.updateView({
    id: (await saved()).id,
    config: { filter: is("Done"), groupBy: { propertyId: points.id } },
  });
  const { view } = shownView(await saved(), { filter: is("Todo") });
  const core = { store, runtime, hosted: null };
  const { id, created } = createRow(core, await definition(), {
    view,
    edited: true,
    me: "local",
    group: "3",
  });
  await created;
  expect((await store.getDoc(id))?.document.properties).toEqual({ Status: "Todo", Points: 3 });
});

test("an empty page is made without the default template", async () => {
  const template = await runtime.ops.database.createRow({
    databaseId,
    title: "Bug",
    values: { [points.id]: 8 },
  });
  await runtime.ops.database.update({
    id: databaseId,
    templateIds: [template.id],
    defaultTemplateId: template.id,
  });
  const make = async (templateId?: string | null) => {
    const { id, created } = createRow({ store, runtime, hosted: null }, await definition(), {
      view: await saved(),
      templateId,
    });
    await created;
    return (await store.getDoc(id))?.document.properties;
  };
  expect(await make()).toEqual({ Points: 8 });
  expect(await make(null)).toEqual({});
});
