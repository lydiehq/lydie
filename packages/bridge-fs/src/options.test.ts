// Options' names in a folder's files, which other programs, older apps and other copies write too.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse, stringify } from "yaml";

import { cleanup, fixtureVault, openTestVault, snapshot, tempDir } from "./test-utils.ts";

afterEach(cleanup);

const BASE = "Tasks/Tasks.base";
const ROW = "Tasks/A.md";

async function seed() {
  const folder = fixtureVault({ "Home.md": "hi\n" });
  const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
  const vault = await openTestVault(folder, { databasePath });
  const { ops } = vault.runtime;
  const db = (await ops.database.create({ workspaceId: vault.workspaceId, title: "Tasks" }))
    .database.id;
  const status = await ops.database.addProperty({
    databaseId: db,
    name: "Status",
    type: "select",
    config: { options: [{ name: "Todo" }, { name: "Done" }] },
  });
  await ops.database.createView({
    databaseId: db,
    name: "Open",
    type: "table",
    config: {
      filter: { type: "condition", propertyId: status.id, op: "eq", value: "Todo" },
    } as never,
  });
  const row = await ops.database.createRow({
    databaseId: db,
    title: "A",
    values: { [status.id]: "Todo" },
  });
  await vault.bridge.idle();
  const read = (path: string) => readFileSync(join(folder, path), "utf8");
  const write = (path: string, text: string) => writeFileSync(join(folder, path), text);
  const rename = () =>
    ops.database.updateOption({
      propertyId: status.id,
      optionId: status.config.options![0]!.id,
      name: "Open",
    });
  const options = async (of = vault) =>
    (await of.runtime.ops.database.get({ id: db })).properties.find((p) => p.id === status.id)!
      .config.options!;
  return {
    folder,
    databasePath,
    vault,
    ops,
    read,
    write,
    rename,
    options,
    rescan: (path: string) => vault.bridge.rescan([path]),
    value: async (of = vault) =>
      (await of.store.getDoc(row.id))!.document.properties.Status as unknown,
  };
}

test("an option renamed in the .base is renamed in the rows' files and the views", async () => {
  const s = await seed();
  s.write(BASE, s.read(BASE).replace("name: Todo", "name: Open"));
  await s.rescan(BASE);
  await s.vault.bridge.idle();
  expect(await s.value()).toBe("Open");
  expect(s.read(ROW)).toContain("Status: Open\n");
  expect(parse(s.read(BASE)).views[1].filters).toEqual({ and: ['Status == "Open"'] });
});

test("a row's file from before a rename is the renamed option, and keeps its bytes", async () => {
  const s = await seed();
  const old = s.read(ROW);
  await s.rename();
  await s.vault.bridge.idle();
  expect(s.read(ROW)).toContain("Status: Open\n");
  s.write(ROW, old);
  await s.rescan(ROW);
  await s.vault.bridge.idle();
  expect([await s.value(), s.read(ROW)]).toEqual(["Open", old]);
  await s.vault.close();

  // Also with the index built again from the files alone.
  const before = snapshot(s.folder);
  const again = await openTestVault(s.folder);
  expect([await s.value(again), snapshot(s.folder)]).toEqual(["Open", before]);
});

test("a word that is no option stays as it is, in the file and in the index", async () => {
  const s = await seed();
  const [row, base] = [s.read(ROW), s.read(BASE)];
  for (const [written, value] of [
    ["todo", "todo"],
    ['" Todo "', " Todo "],
    ["Blocked", "Blocked"],
    ["3", 3],
  ] as const) {
    const text = row.replace("Status: Todo", `Status: ${written}`);
    s.write(ROW, text);
    await s.rescan(ROW);
    await s.vault.bridge.idle();
    expect([await s.value(), s.read(ROW), s.read(BASE)]).toEqual([value, text, base]);
  }
});

test("a .base an older app saved without former names loses none", async () => {
  const s = await seed();
  await s.rename();
  await s.vault.bridge.idle();
  const { formerNames } = (await s.options())[0]!;
  expect(formerNames).toMatchObject([{ name: "Todo" }]);
  const base = parse(s.read(BASE));
  for (const p of base.lydie.properties) for (const o of p.options ?? []) delete o.formerNames;
  const old = stringify(base);
  expect(old).not.toBe(s.read(BASE));
  s.write(BASE, old);
  await s.rescan(BASE);
  await s.vault.bridge.idle();
  expect((await s.options())[0]!.formerNames).toEqual(formerNames!);
  expect(s.read(BASE)).toBe(old);
});
