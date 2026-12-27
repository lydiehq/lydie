import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gettingStartedId } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { assembleCore } from "./core-host";
import { createLiveCache } from "./live-cache";
import { openLocalWorkspace } from "./local-workspace";
import { createPageTree } from "./page-tree";
import type { PageTree } from "./page-tree";
import { linkedPage } from "./pages";

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function databasePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  dirs.push(dir);
  return join(dir, "workspace.sqlite");
}

async function openStore(path: string): Promise<Store> {
  const store = await openNodeStore({ path });
  stores.push(store);
  return store;
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const titles = (tree: PageTree) => tree.getSnapshot().rows.map((row) => row.page.title);

test("the first start mints a workspace with a Getting started page; later ones keep both", async () => {
  const path = databasePath();
  const store = await openStore(path);
  const first = await openLocalWorkspace(store);
  const top = await store.query(queries.children(first.workspaceId, null));
  expect(top.map((page) => page.id)).toEqual([gettingStartedId(first.workspaceId)]);
  await first.runtime.execute("doc.delete", { id: top[0]!.id });
  await store.close();
  stores.pop();

  const reopened = await openStore(path);
  const second = await openLocalWorkspace(reopened);
  expect(second.workspaceId).toBe(first.workspaceId);
  expect(await reopened.query(queries.children(second.workspaceId, null))).toHaveLength(0);
});

test("the tree opens and closes levels, follows changes and keeps unchanged rows", async () => {
  const store = await openStore(databasePath());
  const { runtime, workspaceId } = await openLocalWorkspace(store);
  const saved: string[][] = [];
  const tree = createPageTree(store, workspaceId, { onExpandedChange: (ids) => saved.push(ids) });
  await until(() => !tree.getSnapshot().isLoading);
  expect(titles(tree)).toEqual(["Getting started"]);

  const welcome = tree.getSnapshot().rows[0]!;
  expect(welcome.expandable).toBe(true);
  tree.toggle(welcome.id);
  await until(() => tree.getSnapshot().rows.length > 1);
  expect(saved).toEqual([[welcome.id]]);
  // A collection is a leaf here: its rows are not pages of the tree.
  const collection = tree.getSnapshot().rows.find((row) => row.collection);
  expect(collection?.expandable).toBe(false);

  const page = await runtime.execute("doc.create", { workspaceId, title: "Plans" });
  await until(() => titles(tree).includes("Plans"));
  const kept = tree.getSnapshot().rows[1];
  await runtime.execute("doc.rename", { id: page.id, title: "Plans for May" });
  await until(() => titles(tree).includes("Plans for May"));
  expect(tree.getSnapshot().rows[1]).toBe(kept);

  tree.toggle(welcome.id);
  expect(titles(tree)).toEqual(["Getting started", "Plans for May"]);
  tree.close();
});

test("a live query is shared, and closes some time after its last reader", async () => {
  const store = await openStore(databasePath());
  const { workspaceId } = await openLocalWorkspace(store);
  const cache = createLiveCache(store, 20);
  const query = () => queries.children(workspaceId, null);
  const entry = cache.get(query());
  expect(cache.get(query())).toBe(entry);
  const off = entry.subscribe(() => {});
  await until(() => !entry.getSnapshot().isLoading);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(cache.get(query())).toBe(entry);
  off();
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(cache.get(query())).not.toBe(entry);
  cache.close();
});

test("a workspace that cannot be put together leaves no database open", async () => {
  const path = databasePath();
  const store = await openStore(path);
  const workspace = await openLocalWorkspace(store);
  let closed = 0;
  const broken = {
    ...workspace,
    store: Object.assign(Object.create(store) as typeof store, {
      layouts: { ...store.layouts, load: () => Promise.reject(new Error("disk I/O error")) },
      close: async () => {
        closed++;
        await store.close();
      },
    }),
  };
  const failure = await assembleCore(broken, null).catch((error: Error) => error);
  expect(failure).toMatchObject({ message: "disk I/O error" });
  expect(closed).toBe(1);
  const again = await openStore(path);
  expect((await openLocalWorkspace(again)).workspaceId).toBe(workspace.workspaceId);
});

test("a link in a body leads to the page it names", async () => {
  const store = await openStore(databasePath());
  const { runtime, workspaceId } = await openLocalWorkspace(store);
  const target = await runtime.execute("doc.create", { workspaceId, title: "Road trip" });
  const source = await runtime.execute("doc.create", {
    workspaceId,
    title: "Plans",
    markdown: "See [[Road trip#Day 2|the trip]], [again](Road%20trip.md) and [[Nowhere]].",
  });
  const links = await store.outgoingLinks(source.id);
  expect(linkedPage(links, "Road trip")).toBe(target.id);
  expect(linkedPage(links, "Road%20trip.md")).toBe(target.id);
  expect(linkedPage(links, "Nowhere")).toBeNull();
});
