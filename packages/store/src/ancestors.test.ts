import { afterEach, expect, test } from "bun:test";

import { queries } from "./queries.ts";
import type { Store } from "./store.ts";
import { closeTestStores, nextLive, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

const WS = "ws";

const insert = (store: Store, id: string, parentId: string | null) =>
  store.db.execute(
    "INSERT INTO documents (id, workspace_id, parent_id, title, sort_key, properties) VALUES (?, ?, ?, ?, 'a', '{}')",
    [id, WS, parentId, `Title ${id}`],
  );
const above = async (store: Store, id: string) =>
  (await store.query(queries.ancestors(id))).map((d) => d.id);

test("from the top down to the parent, trashed pages included", async () => {
  const { store, runtime } = await openTestStore();
  const { ops } = runtime;
  const top = await ops.doc.create({ workspaceId: WS, title: "Top" });
  const mid = await ops.doc.create({ workspaceId: WS, title: "Mid", parentId: top.id });
  const leaf = await ops.doc.create({ workspaceId: WS, title: "Leaf", parentId: mid.id });
  const rows = [
    { id: top.id, title: "Top" },
    { id: mid.id, title: "Mid" },
  ];
  expect(await store.query(queries.ancestors(leaf.id))).toEqual(rows);
  expect(await store.query(queries.ancestors(top.id))).toEqual([]);
  await ops.doc.delete({ id: top.id });
  expect(await store.query(queries.ancestors(leaf.id))).toEqual(rows);
});

test("stops below a page this device does not have", async () => {
  const { store } = await openTestStore();
  await insert(store, "top", null);
  await insert(store, "shared", "missing");
  await insert(store, "leaf", "shared");
  expect(await above(store, "leaf")).toEqual(["shared"]);
  expect(await above(store, "shared")).toEqual([]);
});

test("a parent cycle ends, each page once and never the page itself", async () => {
  const { store } = await openTestStore();
  await insert(store, "a", "b");
  await insert(store, "b", "a");
  await insert(store, "leaf", "a");
  expect(await above(store, "a")).toEqual(["b"]);
  expect(await above(store, "leaf")).toEqual(["b", "a"]);
});

test("a deeper page keeps its nearest 64", async () => {
  const { store } = await openTestStore();
  for (let i = 0; i <= 66; i++) await insert(store, `d${i}`, i === 0 ? null : `d${i - 1}`);
  const ids = await above(store, "d66");
  expect(ids).toHaveLength(64);
  expect([ids[0], ids.at(-1)]).toEqual(["d2", "d65"]);
});

test("live: follows a rename above, a move of the page and a move above", async () => {
  const { store, runtime } = await openTestStore();
  const { ops } = runtime;
  const a = await ops.doc.create({ workspaceId: WS, title: "A" });
  const b = await ops.doc.create({ workspaceId: WS, title: "B" });
  const page = await ops.doc.create({ workspaceId: WS, title: "Page", parentId: a.id });
  const live = store.live(queries.ancestors(page.id));
  const shows = (...titles: string[]) =>
    nextLive(live, (rows) => rows.map((r) => r.title).join() === titles.join());
  await shows("A");
  // The first change re-runs the query without its guard; the others go through it.
  await ops.doc.rename({ id: a.id, title: "A1" });
  await shows("A1");
  await ops.doc.rename({ id: a.id, title: "A2" });
  await shows("A2");
  await ops.doc.move({ id: page.id, parentId: b.id });
  await shows("B");
  await ops.doc.move({ id: b.id, parentId: a.id });
  await shows("A2", "B");
  await live.close();
});
