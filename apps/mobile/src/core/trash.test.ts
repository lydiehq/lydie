import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { assembleCore } from "./core-host";
import type { Core } from "./core-host";
import { createPhone } from "./hosted-test-utils";
import { openLocalWorkspace } from "./local-workspace";
import { newPageInSection } from "./page-actions";
import { pageKind } from "./page-kind";
import { asksBeforeTrash, deleteForever, emptyTrash, listTrash, restoreItem } from "./trash";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function localCore(): Promise<Core> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const core = await assembleCore(await openLocalWorkspace(store), null);
  cleanups.push(() => core.close());
  return core;
}

async function hostedCore() {
  const url = "http://127.0.0.1:9";
  const phone = createPhone(url);
  cleanups.push(() => phone.dispose());
  await phone.kv.set(
    `lydie.session:${url}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  return phone.openWorkspace(session, uuid());
}

const page = async (core: Core, title: string, parentId: string | null = null, markdown?: string) =>
  (
    await core.runtime.ops.doc.create({
      workspaceId: core.workspaceId,
      title,
      parentId,
      ...(markdown === undefined ? {} : { markdown }),
    })
  ).id;
const titles = async (core: Core) =>
  (await listTrash(core)).map((item) => `${item.title} +${item.descendantCount}`);

test("the trash lists what went together as one, restores it, and deletes for good", async () => {
  const core = await localCore();
  const trip = await page(core, "Trip");
  await page(core, "Packing", trip);
  const note = await page(core, "Note");
  await core.runtime.ops.doc.delete({ id: trip });
  await core.runtime.ops.doc.delete({ id: note });
  expect((await titles(core)).sort()).toEqual(["Note +0", "Trip +1"]);

  await restoreItem(core, { kind: "document", id: trip });
  expect(await titles(core)).toEqual(["Note +0"]);
  expect(await core.store.query(queries.children(core.workspaceId, trip))).toHaveLength(1);

  await deleteForever(core, { kind: "document", id: note });
  expect(await titles(core)).toEqual([]);
  expect(await core.store.getDoc(note)).toBeNull();

  await core.runtime.ops.doc.delete({ id: trip });
  await emptyTrash(core);
  expect(await core.store.getDoc(trip)).toBeNull();
});

test("a hosted item offers what the person's access to it allows", async () => {
  const hosted = await hostedCore();
  const core = await assembleCore(hosted, hosted);
  for (const level of ["view", "edit", "full", null]) {
    const id = await page(core, String(level));
    if (level) {
      await core.store.db.execute("UPDATE documents SET scope_id = ? WHERE id = ?", [level, id]);
      await core.store.db.execute(
        "INSERT INTO access_scope_members (id, workspace_id, scope_id, level) VALUES (?, ?, ?, ?)",
        [uuid(), core.workspaceId, level, level],
      );
    }
    await core.runtime.ops.doc.delete({ id });
  }
  const offered = Object.fromEntries(
    (await listTrash(core)).map((item) => [item.title, [item.canRestore, item.canDelete]]),
  );
  expect(offered).toEqual({
    view: [false, false],
    edit: [true, false],
    full: [true, true],
    // Not on the server yet: the person's own.
    null: [true, true],
  });
});

test("only a page with something to lose is asked about", async () => {
  const core = await localCore();
  const { workspaceId, runtime } = core;
  const parent = await page(core, "Parent");
  await page(core, "Child", parent);
  const collection = await runtime.ops.database.create({ workspaceId, title: "Tasks" });
  expect(await asksBeforeTrash(core, await page(core, "Empty"))).toBe(false);
  expect(await asksBeforeTrash(core, await page(core, "Blank", null, "\n \n"))).toBe(false);
  expect(await asksBeforeTrash(core, await page(core, "Text", null, "Words\n"))).toBe(true);
  expect(await asksBeforeTrash(core, parent)).toBe(true);
  expect(await asksBeforeTrash(core, collection.database.id)).toBe(true);
});

test("a page made in a teamspace is sent there, and stands there after a restart before it is", async () => {
  const hosted = await hostedCore();
  const { workspaceId, store } = hosted;
  await store.db.execute(
    "INSERT INTO teamspaces (id, workspace_id, name, visibility, is_default, created_at, updated_at) VALUES ('t1', ?, 'General', 'open', 1, '2027-01-01', '2027-01-01')",
    [workspaceId],
  );
  await store.db.execute(
    "INSERT INTO teamspace_members (id, workspace_id, teamspace_id, user_id, role, created_at) VALUES (?, ?, 't1', 'u1', 'member', '2027-01-01')",
    [uuid(), workspaceId],
  );
  const core = await assembleCore(hosted, hosted);
  const team = await newPageInSection(core, "t1");
  const own = await newPageInSection(core, null);
  const sent = (await store.oplog.list()).map(
    ({ input }) => input as { id: string; teamspaceId: string | null },
  );
  expect(sent.map(({ id, teamspaceId }) => [id, teamspaceId])).toEqual([
    [team, "t1"],
    [own, null],
  ]);

  const { tree } = await assembleCore(hosted, hosted);
  cleanups.push(() => tree.close());
  tree.signedInAs("u1");
  const keys = () => tree.getSnapshot().items.map((item) => item.key);
  const deadline = Date.now() + 30_000;
  while (tree.getSnapshot().isLoading && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(keys()).toEqual(["section:t1", team, "section:private", own]);
});

test("a row found by search is known for what it is", async () => {
  const core = await localCore();
  const { workspaceId, runtime } = core;
  const pages = (await runtime.ops.database.create({ workspaceId, title: "Tasks" })).database.id;
  const sheet = (
    await runtime.ops.database.create({ workspaceId, title: "Costs", rows: "records" })
  ).database.id;
  const collections = await core.store.query(queries.databases(workspaceId));
  const kind = (id: string, parentId: string | null) => pageKind(collections, { id, parentId });
  expect([
    kind(pages, null),
    kind("x", pages),
    kind("x", sheet),
    kind("x", null),
    kind("x", "y"),
  ]).toEqual(["collection", "row", "record", "page", "page"]);
});
