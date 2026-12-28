import type { Document, PropertyValue } from "@lydie/contract";

import type { Runtime } from "./runtime.ts";

const wholeNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

// The SQLite store read no number under a key with a double quote or a backslash and gave every new
// row 1. The oldest row keeps a number that several have; the others get the next free ones.
// Ordinary `database.setValues`, so a folder and a cloud workspace follow. Does nothing the second
// time. Returns how many rows got a number.
export async function repairUniqueIds(runtime: Runtime, workspaceId: string): Promise<number> {
  const { databases } = await runtime.ops.database.list({ workspaceId });
  let repaired = 0;
  for (const { id: databaseId } of databases) {
    const { properties } = await runtime.ops.database.get({ id: databaseId });
    const misread = properties.filter((p) => p.type === "uniqueId" && /["\\]/.test(p.key));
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
        const updates: { rowId: string; set: Record<string, PropertyValue> }[] = [];
        for (const p of misread) {
          const numbers = rows.map((row) => row.properties[p.key]);
          let next = Math.max(0, ...numbers.filter(wholeNumber)) + 1;
          const used = new Set<number>();
          for (const [i, row] of rows.entries()) {
            const n = numbers[i];
            if (!wholeNumber(n)) continue;
            if (used.has(n)) updates.push({ rowId: row.id, set: { [p.id]: next++ } });
            else used.add(n);
          }
        }
        if (updates.length > 0) await ops.database.setValues({ databaseId, updates, exact: true });
        return updates.length;
      },
      { history: false },
    );
  }
  return repaired;
}

const madeAt = (row: Pick<Document, "createdAt" | "id">) => `${row.createdAt} ${row.id}`;
