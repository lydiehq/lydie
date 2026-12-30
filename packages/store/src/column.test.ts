import { afterEach, expect, test } from "bun:test";

import type { Properties } from "@lydie/contract";
import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

test("what rows hold under a key: none, the first, or all, and the same as in memory", async () => {
  const { store } = await openTestStore("local");
  for (const ports of [store.ports, createMemoryPorts()]) {
    const { ops } = createRuntime({ ...ports, actor: { type: "user", id: "ada" } });
    const workspaceId = "01970000-0000-7000-8000-000000000001";
    const { database } = await ops.database.create({ workspaceId, title: "Tasks" });
    const parentId = database.id;
    const row = async (properties: Properties) =>
      (await ops.doc.create({ workspaceId, title: "Row", parentId, properties })).id;
    const key = `a "b" \\ c.d`;
    const read = (of: string, limit?: number) =>
      ports.db.read((tx) => tx.databases!.column!(parentId, of, limit));
    await row({});
    for (const nothing of [null, "", []]) await row({ [key]: nothing });
    await ops.doc.delete({ id: await row({ [key]: "In the trash" }) });
    expect(await read(key)).toEqual([]);
    const ids: string[] = [];
    for (const value of ["é", 0, false, ["a"]]) ids.push(await row({ [key]: value }));
    expect(await read(key)).toEqual(
      ['"é"', "0", "false", '["a"]'].map((value, i) => ({ id: ids[i]!, value })),
    );
    expect(await read(key, 1)).toHaveLength(1);
    expect(await read("constructor")).toEqual([]);
  }
});
