import { expect, test } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

async function workspace() {
  const { ops } = createRuntime({ ...createMemoryPorts(), actor: { type: "user", id: "u1" } });
  for (const title of ["Seeds one", "Seeds two", "Seeds three", "Seeds four", "Seeds five"])
    await ops.doc.create({ workspaceId: "ws", title });
  return ops;
}

test("the tree comes in pages, and whole when no limit is given", async () => {
  const ops = await workspace();
  const titles: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await ops.doc.listTree({ workspaceId: "ws", limit: 2, cursor });
    titles.push(page.entries.map((e) => e.title));
    cursor = page.nextCursor;
  } while (cursor);
  expect(titles).toEqual([
    ["Seeds one", "Seeds two"],
    ["Seeds three", "Seeds four"],
    ["Seeds five"],
  ]);
  const whole = await ops.doc.listTree({ workspaceId: "ws" });
  expect(whole.entries).toHaveLength(5);
  expect(whole).not.toHaveProperty("nextCursor");
});

test("search goes on where the page before ended, each page once", async () => {
  const ops = await workspace();
  const search = { workspaceId: "ws", query: "seeds", limit: 3 };
  const first = await ops.doc.search(search);
  const second = await ops.doc.search({ ...search, cursor: first.nextCursor });
  expect([first.hits.length, second.hits.length]).toEqual([3, 2]);
  expect(second.nextCursor).toBeUndefined();
  expect(new Set([...first.hits, ...second.hits].map((h) => h.id)).size).toBe(5);
  await expect(ops.doc.search({ ...search, cursor: "nonsense" })).rejects.toThrow("not a cursor");
});
