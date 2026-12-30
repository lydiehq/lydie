import { afterEach, expect, test } from "bun:test";

import { openNodeStore } from "./node.ts";
import type { StoreMode } from "./schema.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

const column = (name: string) => `CAST(json_extract(data, '$.${name}') as TEXT)`;

// No migration says so: PowerSync compares the declared indexes with the file's at every open, for the
// workspaces that never sync too.
test.each(["local", "synced"] as StoreMode[])(
  "a %s database with the indexes of an earlier version has today's once it is opened",
  async (mode) => {
    const { store, runtime, path } = await openTestStore(mode);
    const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Kept" });
    const table = mode === "local" ? "ps_data_local__documents" : "ps_data__documents";
    const indexes = async (from: typeof store) =>
      from.db.getAll<{ name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name",
        [table],
      );
    const today = await indexes(store);
    expect(today.map(({ name }) => name)).toEqual([`${table}__parent`, `${table}__tree`]);
    expect(today[0]!.sql).toContain("deleted_at");

    // As 2.0.0-alpha.1 to cfafc957 made them.
    await store.db.writeTransaction(async (tx) => {
      for (const { name } of today) await tx.execute(`DROP INDEX "${name}"`);
      await tx.execute(`CREATE INDEX "${table}__parent" ON "${table}"(${column("parent_id")})`);
      await tx.execute(
        `CREATE INDEX "${table}__tree" ON "${table}"(${["workspace_id", "parent_id", "sort_key"].map(column).join(", ")})`,
      );
    });
    expect(await indexes(store)).not.toEqual(today);
    await store.close();

    const again = await openNodeStore({ path, mode, maintenanceDelayMs: 2 ** 31 - 1 });
    try {
      expect(await indexes(again)).toEqual(today);
      expect((await again.getDoc(id))?.document.title).toBe("Kept");
    } finally {
      await again.close();
    }
  },
);
