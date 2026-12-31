import { afterEach, expect, spyOn, test } from "bun:test";

import { listTrash } from "@lydie/contract/screens";

import { pageReads } from "./page-reads.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

test("the trash of a cloud workspace is read in a few queries, however many pages it has", async () => {
  const { store, runtime } = await openTestStore("synced");
  const ids = Array.from(
    { length: 500 },
    (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, "0")}`,
  );
  const at = "'2027-01-05T09:00:00.000Z'";
  await store.db.writeTransaction(async (tx) => {
    await tx.execute(
      `INSERT INTO documents (id, workspace_id, title, sort_key, properties, created_at, updated_at,
                              deleted_at, scope_id)
       SELECT value, 'ws1', 'Page ' || key, 'a0', '{}', ${at}, ${at}, ${at},
              CASE key % 3 WHEN 0 THEN 'mine' WHEN 1 THEN 'read' ELSE NULL END
       FROM json_each(?)`,
      [JSON.stringify(ids)],
    );
    for (const [scope, level] of [
      ["mine", "full"],
      ["read", "view"],
    ])
      await tx.execute(
        "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES (?, ?, 'ws1', ?)",
        [scope, scope, level],
      );
  });
  const asked: string[] = [];
  const getAll = store.db.getAll.bind(store.db);
  spyOn(store.db, "getAll").mockImplementation(((sql: string, parameters?: unknown[]) => {
    asked.push(sql);
    return getAll(sql, parameters);
  }) as typeof store.db.getAll);

  const items = await listTrash({
    // The screen asks for 100; the rule holds for as many as there are.
    writer: {
      execute: (id, input) => runtime.execute(id, { ...input, limit: 500 } as typeof input),
    },
    reads: pageReads(store, "ws1"),
    workspaceId: "ws1",
    hosted: true,
  });
  expect(items.length).toBe(500);
  expect(asked.length).toBe(1);
  for (const item of items) {
    const i = ids.indexOf(item.id);
    expect([item.canRestore, item.canDelete]).toEqual(i % 3 === 1 ? [false, false] : [true, true]);
  }
});

test("a page may be edited with edit access to it, or when it is on this device only", async () => {
  const { store } = await openTestStore("synced");
  const page = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
  await store.db.writeTransaction(async (tx) => {
    for (const [n, level] of [
      [1, "full"],
      [2, "edit"],
      [3, "comment"],
      [4, "view"],
      [5, null],
      [6, undefined],
    ] as const) {
      const scope = level === undefined ? null : `s${n}`;
      await tx.execute(
        `INSERT INTO documents (id, workspace_id, title, sort_key, properties, scope_id)
         VALUES (?, 'ws1', 'Page', 'a0', '{}', ?)`,
        [page(n), scope],
      );
      if (level)
        await tx.execute(
          "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES (?, ?, 'ws1', ?)",
          [scope, scope, level],
        );
    }
  });
  const ids = [1, 2, 3, 4, 5, 6, 7].map(page);
  const editable = await store.ports.db.read((tx) => tx.docs.editable!(ids));
  expect([...editable].sort()).toEqual([page(1), page(2), page(6)]);
});
