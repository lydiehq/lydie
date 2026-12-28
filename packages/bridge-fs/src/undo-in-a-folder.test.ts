// An undo in a workspace kept in a folder, where the bridge writes too: it tidies what was just made, and brings
// in what another program wrote.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fixtureVault, openTestVault } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const isTrashed = async (vault: Vault, id: string) =>
  (await vault.store.getDoc(id))?.document.deletedAt !== null;
const titleOf = async (vault: Vault, id: string) => (await vault.store.getDoc(id))?.document.title;

test("a page just made is undone, though the bridge gave it an empty text", async () => {
  const vault = await openTestVault(fixtureVault({}));
  const { id } = await vault.runtime.ops.doc.create({
    workspaceId: vault.workspaceId,
    title: "New",
  });
  expect((await vault.store.getDoc(id))?.document.updatedBy).toBe("local");
  expect(await vault.runtime.history.undo()).toBe(true);
  expect(await isTrashed(vault, id)).toBe(true);
});

test("a table pasted into a new collection is undone and done again", async () => {
  const vault = await openTestVault(fixtureVault({}));
  const { ops } = vault.runtime;
  const { database } = await ops.database.create({
    workspaceId: vault.workspaceId,
    title: "Table",
  });
  const rowsLeft = async () =>
    (await ops.database.query({ databaseId: database.id })).rows.map(({ title }) => title);
  await vault.runtime.transaction("Paste table", async (tx) => {
    const { id: databaseId } = database;
    await tx.database.changeSchema({
      databaseId,
      add: [
        { name: "Points", type: "number" },
        { name: "Status", type: "select", config: { options: [{ name: "Todo" }] } },
        { name: "Due", type: "date" },
      ],
    });
    await tx.database.writeRows({
      databaseId,
      rows: [
        { title: "Ada", values: { Points: 3, Status: "Todo", Due: "2026-11-13" } },
        { title: "Ken", values: { Points: 1 } },
      ],
    });
  });
  for (let i = 0; i < 2; i++) {
    expect(await vault.runtime.history.undo()).toBe(true);
    expect(await rowsLeft()).toEqual([]);
    expect(await vault.runtime.history.redo()).toBe(true);
    expect((await rowsLeft()).sort()).toEqual(["Ada", "Ken"]);
  }
});

test("a title no file can have is undone, though the bridge changed it to one that can", async () => {
  const vault = await openTestVault(fixtureVault({}));
  const { ops, history } = vault.runtime;
  const { id } = await ops.doc.create({ workspaceId: vault.workspaceId, title: "Plan" });
  await ops.doc.rename({ id, title: "This / that" });
  expect(await titleOf(vault, id)).not.toBe("This / that");
  expect(await history.undo()).toBe(true);
  expect(await titleOf(vault, id)).toBe("Plan");
});

test("what another program wrote on a new page is not undone with it", async () => {
  const folder = fixtureVault({});
  const vault = await openTestVault(folder);
  const { id } = await vault.runtime.ops.doc.create({
    workspaceId: vault.workspaceId,
    title: "New",
  });
  const file = readdirSync(folder).find((name) => name.startsWith("New"))!;
  const path = join(folder, file);
  writeFileSync(path, `${readFileSync(path, "utf8")}\nWritten elsewhere\n`);
  await vault.bridge.rescan([file]);
  let refused = "";
  await vault.runtime.history.undo().catch((error: Error) => (refused = error.message));
  expect(refused).toContain("changed again since");
  expect(await isTrashed(vault, id)).toBe(false);
});

test("each kind of value set in a row is undone and done again", async () => {
  const vault = await openTestVault(fixtureVault({}));
  const { ops, history } = vault.runtime;
  const { database } = await ops.database.create({ workspaceId: vault.workspaceId, title: "T" });
  const databaseId = database.id;
  const page = await ops.doc.create({ workspaceId: vault.workspaceId, title: "Elsewhere" });
  const values: Record<string, [string, unknown, object?]> = {
    text: ["text", " 2026-01-01: yes # no "],
    number: ["number", 1.5],
    date: ["date", "2026-11-13"],
    moment: ["date", "2026-11-13T10:00:00"],
    box: ["checkbox", true],
    url: ["url", "https://example.com/?a=1&b=2"],
    one: ["select", "Yes"],
    many: ["multiSelect", ["b", "a"]],
    related: ["relation", [page.id], { relation: { databaseId, twoWay: true } }],
  };
  const row = await ops.database.createRow({ databaseId, title: "Row" });
  const other = await ops.database.createRow({ databaseId, title: "Other" });
  values.related![1] = [other.id];
  const refused: string[] = [];
  for (const [name, [type, value, config]] of Object.entries(values)) {
    const property = await ops.database.addProperty({
      databaseId,
      name,
      type: type as "text",
      ...(config ? { config } : {}),
    });
    await ops.database.setValues({
      databaseId,
      updates: [{ rowId: row.id, set: { [property.id]: value as string } }],
    });
    for (const direction of ["undo", "redo", "undo", "redo"] as const)
      await history[direction]().catch((error: Error) =>
        refused.push(`${name} ${direction}: ${error.message}`),
      );
  }
  expect(refused).toEqual([]);
});
