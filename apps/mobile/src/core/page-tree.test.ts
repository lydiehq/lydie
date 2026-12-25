import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openLocalWorkspace } from "./local-workspace";
import type { LocalWorkspace } from "./local-workspace";
import { createPageTree } from "./page-tree";
import type { PageTree } from "./page-tree";

let dir: string;
let store: Store;
let workspace: LocalWorkspace;
let tree: PageTree | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  workspace = await openLocalWorkspace(store);
  for (const page of await store.query(queries.children(workspace.workspaceId, null)))
    await workspace.runtime.ops.doc.delete({ id: page.id });
});

afterEach(async () => {
  tree?.close();
  tree = undefined;
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = async (title: string, parentId: string | null = null) =>
  (await workspace.runtime.ops.doc.create({ workspaceId: workspace.workspaceId, title, parentId }))
    .id;

// As sync brings them: the space of a page, the teamspaces and who is in them.
const place = (id: string, teamspaceId: string | null, ownerId: string | null) =>
  store.db.execute("UPDATE documents SET teamspace_id = ?, private_owner_id = ? WHERE id = ?", [
    teamspaceId,
    ownerId,
    id,
  ]);
const teamspace = (id: string, name: string, isDefault: boolean) =>
  store.db.execute(
    "INSERT INTO teamspaces (id, workspace_id, name, visibility, is_default, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?, ?)",
    [id, workspace.workspaceId, name, isDefault ? 1 : 0, "2027-01-01", "2027-01-01"],
  );
const enrol = (teamspaceId: string, userId: string) =>
  store.db.execute(
    "INSERT INTO teamspace_members (id, workspace_id, teamspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?, 'member', ?)",
    [uuid(), workspace.workspaceId, teamspaceId, userId, "2027-01-01"],
  );

// The list as someone reads it.
const lines = () =>
  tree!
    .getSnapshot()
    .items.map((item) =>
      item.kind === "section"
        ? `# ${item.section.title}`
        : item.kind === "empty"
          ? "(empty)"
          : `${"  ".repeat(item.row.depth)}${item.row.page.title}`,
    );

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(lines())}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const shows = (expected: string[]) =>
  until(() => JSON.stringify(lines()) === JSON.stringify(expected));

test("a hosted workspace's pages stand where they live, and never as shared on the way", async () => {
  await teamspace("t1", "General", true);
  await teamspace("t2", "Design", false);
  await teamspace("t3", "Sales", false);
  await enrol("t1", "me");
  await enrol("t2", "me");
  await enrol("t3", "someone");
  const handbook = await add("Handbook");
  await place(handbook, "t1", null);
  await add("Holidays", handbook);
  await place(await add("Diary"), null, "me");
  // Made here a moment ago.
  await add("New idea");
  await place(await add("Forecast"), "t3", null);
  await place(await add("Their note"), null, "someone");

  const collapsed: string[][] = [];
  tree = createPageTree(store, workspace.workspaceId, {
    expanded: [handbook],
    onCollapsedChange: (keys) => collapsed.push(keys),
  });
  const seen: string[][] = [];
  tree.subscribe(() => seen.push(lines()));
  tree.signedInAs("me");
  const all = [
    "# Design",
    "(empty)",
    "# General",
    "Handbook",
    "  Holidays",
    "# Private",
    "Diary",
    "New idea",
    "# Shared with you",
    "Forecast",
    "Their note",
  ];
  await shows(all);
  expect(seen[0]).toEqual(all);
  const sections = tree
    .getSnapshot()
    .items.flatMap((item) => (item.kind === "section" ? [item.section.teamspaceId] : []));
  expect(sections).toEqual(["t2", "t1", null, undefined]);

  tree.toggleSection("t1");
  expect(lines().slice(0, 5)).toEqual(["# Design", "(empty)", "# General", "# Private", "Diary"]);
  expect(collapsed).toEqual([["t1"]]);
});

test("a workspace with one teamspace calls it Workspace, as the web does", async () => {
  await teamspace("t1", "General", true);
  await enrol("t1", "me");
  await place(await add("Handbook"), "t1", null);
  tree = createPageTree(store, workspace.workspaceId);
  tree.signedInAs("me");
  await shows(["# Workspace", "Handbook", "# Private", "(empty)"]);

  // Made in the teamspace here: the row says so only once the server has it.
  const id = await add("Agenda");
  await shows(["# Workspace", "Handbook", "# Private", "Agenda"]);
  tree.place(id, "t1");
  expect(lines()).toEqual(["# Workspace", "Handbook", "Agenda", "# Private", "(empty)"]);
});

test("favorites stand on top in the order added, without those in the trash", async () => {
  const { ops } = workspace.runtime;
  const trip = await add("Trip");
  const packing = await add("Packing", trip);
  tree = createPageTree(store, workspace.workspaceId);
  await shows(["Trip"]);
  await ops.favorite.add({ documentId: packing });
  await ops.favorite.add({ documentId: trip });
  await shows(["# Favorites", "Packing", "Trip", "# Documents", "Trip"]);
  await ops.doc.delete({ id: packing });
  await shows(["# Favorites", "Trip", "# Documents", "Trip"]);
  await ops.doc.restore({ id: packing });
  await shows(["# Favorites", "Packing", "Trip", "# Documents", "Trip"]);
  tree.toggleSection("documents");
  expect(lines()).toEqual(["# Favorites", "Packing", "Trip", "# Documents"]);
  // The heading leaves with the favorites, and the pages under it must not.
  await ops.favorite.remove({ documentId: packing });
  await ops.favorite.remove({ documentId: trip });
  await shows(["Trip"]);
});
