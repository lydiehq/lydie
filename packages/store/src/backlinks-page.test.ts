import { afterEach, expect, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

test("a page of backlinks has all links of so many linking pages, by title, on both stores", async () => {
  const sqlite = (await openTestStore()).runtime;
  const memory = createRuntime({ ...createMemoryPorts(), actor: { type: "user", id: "u1" } });
  for (const { ops } of [sqlite, memory]) {
    const { id } = await ops.doc.create({ workspaceId: "ws1", title: "Hub" });
    for (const title of ["C", "A", "D", "B"])
      await ops.doc.create({ workspaceId: "ws1", title, markdown: "[[Hub]] and [[Hub#Part]]" });
    const gone = await ops.doc.create({ workspaceId: "ws1", title: "0", markdown: "[[Hub]]" });
    await ops.doc.delete({ id: gone.id });
    const titles = async (page: { limit?: number; offset?: number }) =>
      (await ops.doc.backlinks({ id, ...page })).backlinks.map((link) => link.source.title);
    expect(await titles({})).toEqual(["A", "A", "B", "B", "C", "C", "D", "D"]);
    expect(await titles({ limit: 2 })).toEqual(["A", "A", "B", "B"]);
    expect(await titles({ limit: 2, offset: 3 })).toEqual(["D", "D"]);
    expect(await titles({ offset: 4 })).toEqual([]);
  }
});
