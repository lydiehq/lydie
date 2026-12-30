import { afterEach, expect, test } from "bun:test";

import { repairUniqueIds } from "@lydie/runtime";

import { migrate } from "./migrations.ts";
import type { StoreMode } from "./schema.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

async function tasks(mode: StoreMode, key = "no") {
  const { store, runtime } = await openTestStore(mode);
  const { ops } = runtime;
  const { database } = await ops.database.create({ workspaceId: "ws1", title: "Tasks" });
  const property = await ops.database.addProperty({
    databaseId: database.id,
    name: "No",
    key,
    type: "uniqueId",
  });
  const make = async () => (await ops.database.createRow({ databaseId: database.id })).id;
  const next = (of = key) =>
    store.ports.db.write((tx) => tx.databases!.nextUniqueId(database.id, of));
  const internal = store.db.schema.tables.find((t) => t.name === "documents")!.internalName;
  // As sync writes: into PowerSync's own table.
  const arrives = (id: string, values: object, parent: string | null = database.id) =>
    store.db.execute(
      `INSERT INTO ${internal} (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
      [
        id,
        JSON.stringify({
          workspace_id: "ws1",
          parent_id: parent,
          title: id,
          sort_key: "z",
          properties: JSON.stringify(values),
        }),
      ],
    );
  return { store, runtime, ops, database, property, make, next, arrives, internal };
}

test("the next number follows every way a row or its property changes", async () => {
  const { ops, database, property, make, next, runtime } = await tasks("local");
  const rows = [await make(), await make(), await make()];
  expect(await next()).toBe(4);
  await ops.doc.setProperties({ id: rows[2]!, set: { no: 9 } });
  expect(await next()).toBe(10);
  await runtime.history.undo();
  expect(await next()).toBe(4);
  await ops.doc.delete({ id: rows[2]! });
  expect(await next()).toBe(4);
  await ops.doc.purge({ id: rows[2]! });
  expect(await next()).toBe(3);
  await ops.doc.move({ id: rows[1]!, parentId: null });
  expect(await next()).toBe(2);
  await ops.doc.move({ id: rows[1]!, parentId: database.id });
  expect(await next()).toBe(3);
  await ops.database.updateProperty({ id: property.id, key: 'the "no"' });
  expect(await next('the "no"')).toBe(3);
  expect(await next()).toBe(1);
  await ops.database.deleteProperty({ id: property.id });
  await ops.database.restoreProperty({ id: property.id });
  expect(await next('the "no"')).toBe(3);
});

test("rows another device made offline are counted when they arrive, before or after their property", async () => {
  const { store, make, next, arrives, database, internal } = await tasks("synced");
  await make();
  await make();
  // Both devices made a row 3 while apart.
  await make();
  await arrives("theirs-3", { no: 3 });
  expect(await next()).toBe(4);
  await arrives("theirs-7", { no: 7 });
  expect(await next()).toBe(8);
  // The server gives one of the two another number.
  await arrives("theirs-3", { no: 8 });
  expect(await next()).toBe(9);
  await arrives("theirs-3", { no: 8 }, null);
  await store.db.execute(`DELETE FROM ${internal} WHERE id = 'theirs-7'`);
  expect(await next()).toBe(4);

  await arrives("early", { later: 5 });
  const properties = internal.replace("documents", "database_properties");
  await store.db.execute(`INSERT INTO ${properties} (id, data) VALUES ('p', ?)`, [
    JSON.stringify({
      database_id: database.id,
      workspace_id: "ws1",
      type: "uniqueId",
      key: "later",
    }),
  ]);
  expect(await next("later")).toBe(6);
});

test("the repair of shared numbers is counted, by an operation and by migration 14 before 15", async () => {
  const key = 'the "no"';
  for (const by of ["operation", "migration"]) {
    const { store, runtime, ops, database, property, make, next } = await tasks("local", key);
    const rowIds = [await make(), await make(), await make()];
    await ops.database.setValues({ databaseId: database.id, rowIds, set: { [property.id]: 1 } });
    expect(await next(key)).toBe(2);
    if (by === "operation") expect(await repairUniqueIds(runtime, "ws1")).toBe(2);
    else {
      await store.db.execute("DROP TABLE unique_numbers");
      await store.db.execute("DROP TABLE unique_keys");
      for (const { name } of await store.db.getAll<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'lydie_number_%'",
      ))
        await store.db.execute(`DROP TRIGGER ${name}`);
      await store.db.execute("UPDATE lydie_meta SET value = '13' WHERE key = 'schema_version'");
      await migrate(store.db);
    }
    expect(await next(key)).toBe(4);
  }
});
