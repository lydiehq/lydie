import { afterEach, expect, test } from "bun:test";

import { queries } from "./queries.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

const WS = "ws";

test("pagesWithValue lists the pages doc.deletePropertyValue changes, and it changes them", async () => {
  const { store, runtime } = await openTestStore();
  const { ops } = runtime;
  const list = await ops.doc.create({
    workspaceId: WS,
    title: "List",
    properties: { tags: ["x", "y"] },
  });
  const single = await ops.doc.create({
    workspaceId: WS,
    title: "Single",
    properties: { tags: "x" },
  });
  await ops.doc.create({ workspaceId: WS, title: "Other", properties: { tags: ["y"], x: "x" } });
  await ops.doc.create({ workspaceId: "elsewhere", title: "Away", properties: { tags: ["x"] } });
  const trashed = await ops.doc.create({
    workspaceId: WS,
    title: "Gone",
    properties: { tags: ["x"] },
  });
  await ops.doc.delete({ id: trashed.id });
  const owning = await ops.database.create({ workspaceId: WS, title: "Owning" });
  await ops.database.addProperty({
    databaseId: owning.database.id,
    name: "tags",
    type: "multiSelect",
    config: { options: [{ name: "x" }] },
  });
  await ops.doc.create({
    workspaceId: WS,
    parentId: owning.database.id,
    title: "Owned",
    properties: { tags: ["x"] },
  });
  const plain = await ops.database.create({ workspaceId: WS, title: "Plain" });
  const row = await ops.doc.create({
    workspaceId: WS,
    parentId: plain.database.id,
    title: "Row",
    properties: { tags: ["x"] },
  });

  const expected = [list.id, single.id, row.id].sort();
  const found = await store.query(queries.pagesWithValue(WS, "tags", "x"));
  expect(found.map((d) => d.id)).toEqual(expected);

  const { updated } = await ops.doc.deletePropertyValue({
    workspaceId: WS,
    key: "tags",
    value: "x",
  });
  expect([...updated].sort()).toEqual(expected);
  expect(await store.query(queries.pagesWithValue(WS, "tags", "x"))).toEqual([]);
  expect((await ops.doc.get({ id: list.id })).document.properties).toEqual({ tags: ["y"] });
});
