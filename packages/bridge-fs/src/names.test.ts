import { afterEach, expect, test } from "bun:test";

import { cleanup, fixtureVault, openTestVault } from "./test-utils.ts";

afterEach(cleanup);

test("a folder and a property may be called as what every object has", async () => {
  const vault = await openTestVault(
    fixtureVault({
      "constructor.md": "The page of the folder\n",
      "constructor/One.md": "---\ntoString: 1\n---\nOne\n",
      "constructor/Two.md": "Two\n",
      "valueOf.md": "Three\n",
    }),
  );
  const { ops } = vault.runtime;
  const { workspaceId } = vault;
  const children = async (parentId: string | null) =>
    (await ops.doc.listChildren({ workspaceId, ...(parentId ? { parentId } : {}) })).entries;
  const top = await children(null);
  expect(top.map(({ title }) => title).sort()).toEqual(["constructor", "valueOf"]);
  const { id } = top.find(({ title }) => title === "constructor")!;
  const inside = await children(id);
  expect(inside.map(({ title, properties }) => [title, properties])).toEqual([
    ["One", { toString: 1 }],
    ["Two", {}],
  ]);
  // The order of a folder is kept by its name.
  await ops.doc.move({ id: inside[1]!.id, parentId: id, beforeId: inside[0]!.id });
  expect((await children(id)).map(({ title }) => title)).toEqual(["Two", "One"]);
});
