import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openLocalWorkspace } from "./local-workspace.ts";
import type { LocalWorkspace } from "./local-workspace.ts";
import { createPageTree, LEVEL_FIRST } from "./page-tree.ts";
import type { PageTree } from "./page-tree.ts";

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
          : item.kind === "jump"
            ? `> ${item.rows.map((row) => row.page.title).join(", ")}`
            : item.kind === "more"
              ? "(more)"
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
  expect(lines()).toEqual(["# Workspace", "Agenda", "Handbook", "# Private", "(empty)"]);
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

test("what was opened stands first, filled up with what changed, without the trash", async () => {
  const { ops } = workspace.runtime;
  const ids: string[] = [];
  for (const title of ["One", "Two", "Three"]) ids.push(await add(title));
  const kept: string[][] = [];
  tree = createPageTree(store, workspace.workspaceId, {
    opened: [{ id: ids[0]!, at: 1 }],
    onOpenedChange: (opened) => kept.push(opened.map((o) => o.id)),
  });
  await shows(["# Jump back in", "> One, Three, Two", "# Documents", "One", "Two", "Three"]);
  tree.visited(ids[1]!);
  await shows(["# Jump back in", "> Two, One, Three", "# Documents", "One", "Two", "Three"]);
  expect(kept).toEqual([[ids[1]!, ids[0]!]]);
  // Two pages are found as fast in the list itself.
  await ops.doc.delete({ id: ids[1]! });
  await shows(["One", "Three"]);
});

async function seed(count: number, parentId: string | null, owner: string | null) {
  await store.db.writeTransaction(async (tx) => {
    for (let i = 0; i < count; i++)
      await tx.execute(
        `INSERT INTO documents (id, workspace_id, parent_id, title, sort_key, properties, private_owner_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?, '2027-01-01', '2027-01-01')`,
        [
          uuid(),
          workspace.workspaceId,
          parentId,
          `Page ${i}`,
          `b${String(i).padStart(6, "0")}`,
          owner,
        ],
      );
  });
}

test("Home reads and draws as little of 5,000 pages as of 100", async () => {
  const parent = await add("Archive");
  await place(parent, null, "me");
  await seed(2_500, null, "me");
  await seed(2_500, parent, null);

  let read = 0;
  let asked = 0;
  const counting = {
    live: ((query, options) => {
      asked++;
      return store.live(
        {
          ...query,
          map: (row) => {
            read++;
            return query.map(row);
          },
        },
        options,
      );
    }) as Store["live"],
  };
  tree = createPageTree(counting, workspace.workspaceId, { expanded: [parent], opened: [] });
  tree.signedInAs("me");
  await until(() => !tree!.getSnapshot().isLoading);
  const { items, rows } = tree.getSnapshot();
  expect(rows).toHaveLength(2 * LEVEL_FIRST);
  expect(items.length).toBeLessThan(2 * LEVEL_FIRST + 10);
  // Twice: before it is known who is signed in the pages are asked for as one list.
  expect(read).toBeLessThan(4 * LEVEL_FIRST + 60);

  // What is asked before the first paint, whatever the workspace holds.
  expect(asked).toBeLessThanOrEqual(11);

  // More of a level, without the rows there leaving in between.
  const most = items.find((item) => item.kind === "more" && item.depth === 1);
  if (most?.kind !== "more") throw new Error("The opened page says nothing of the rest");
  const seen: number[] = [];
  tree.subscribe(() => seen.push(tree!.getSnapshot().rows.length));
  tree.showMore(most.level);
  await until(() => tree!.getSnapshot().rows.length > 3 * LEVEL_FIRST);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(2 * LEVEL_FIRST);
}, 60_000);

test("says once which pages may be opened next: the cards, and the first of a page expanded", async () => {
  const ids: Record<string, string> = {};
  for (const title of ["One", "Two"]) ids[title] = await add(title);
  for (let i = 0; i < 12; i++) ids[`In ${i}`] = await add(`In ${i}`, ids.One);
  const likely: string[][] = [];
  const titleOf = (id: string) => Object.keys(ids).find((title) => ids[title] === id)!;
  const opened = ["One", "Two", "In 11"].map((title) => ({ id: ids[title]!, at: 1 }));
  tree = createPageTree(store, workspace.workspaceId, {
    opened,
    onLikely: (found) => likely.push(found.map(titleOf)),
  });
  await until(() => !tree!.getSnapshot().isLoading);
  await until(() => likely.length === 1);
  expect(likely[0]!.slice(0, 3)).toEqual(["One", "Two", "In 11"]);
  tree.visited(ids.Two!);
  tree.toggle(ids.One!);
  await until(() => likely.length === 2);
  expect(likely[1]).toEqual(Array.from({ length: 10 }, (_, i) => `In ${i}`));
  tree.toggle(ids.One!);
  await workspace.runtime.ops.doc.rename({ id: ids.Two!, title: "Two again" });
  await until(() => lines().includes("Two again"));
  expect(likely).toHaveLength(2);
});
