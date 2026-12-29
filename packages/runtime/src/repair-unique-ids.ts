import { ownValue } from "@lydie/contract";
import type { Document } from "@lydie/contract";

import type { Runtime } from "./runtime.ts";

const wholeNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

export const isMisreadKey = (key: string) => /["\\]/.test(key);

// The rows, oldest first, that have a number an older one has, with the next free ones.
export function renumbered(
  rows: readonly { id: string; n: unknown }[],
): { id: string; n: number }[] {
  const used = new Set<number>();
  let next = rows.reduce((most, { n }) => (wholeNumber(n) ? Math.max(most, n) : most), 0) + 1;
  return rows.flatMap(({ id, n }) => {
    if (!wholeNumber(n)) return [];
    if (used.has(n)) return [{ id, n: next++ }];
    used.add(n);
    return [];
  });
}

// The SQLite store read no number under a key with a double quote or a backslash and gave every new
// row 1. The oldest row keeps a number that several have; the others get the next free ones.
// Ordinary `database.setValues`, so a folder and a cloud workspace follow. (A local workspace
// without a folder is repaired by the store's migration 14.) Does nothing the second
// time. Returns how many rows got a number.
export async function repairUniqueIds(runtime: Runtime, workspaceId: string): Promise<number> {
  const { databases } = await runtime.ops.database.list({ workspaceId });
  let repaired = 0;
  for (const { id: databaseId } of databases) {
    const { properties } = await runtime.ops.database.get({ id: databaseId });
    const misread = properties.filter((p) => p.type === "uniqueId" && isMisreadKey(p.key));
    if (misread.length === 0) continue;
    repaired += await runtime.transaction(
      "Number rows",
      async (ops) => {
        const { entries } = await ops.doc.listChildren({
          workspaceId,
          parentId: databaseId,
          includeDeleted: true,
        });
        const rows = [...entries].sort((a, b) => (madeAt(a) < madeAt(b) ? -1 : 1));
        const updates = misread.flatMap((p) =>
          renumbered(rows.map((row) => ({ id: row.id, n: ownValue(row.properties, p.key) }))).map(
            ({ id, n }) => ({ rowId: id, set: { [p.id]: n } }),
          ),
        );
        if (updates.length > 0) await ops.database.setValues({ databaseId, updates, exact: true });
        return updates.length;
      },
      { history: false },
    );
  }
  return repaired;
}

const madeAt = (row: Pick<Document, "createdAt" | "id">) => `${row.createdAt} ${row.id}`;
