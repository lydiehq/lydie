// Writes an imported table (`table-import.ts`) into a collection that has only its title
// property, through `database.changeSchema` and `database.writeRows`, inside the caller's
// transaction: one undo step.
import type { TransactionOps } from "@lydie/plugin-api";
import type { DatabaseDefinition, PropertyValue } from "@lydie/plugin-api/databases";

import type { ImportedTable } from "./table-import.ts";

const ROWS_PER_CALL = 1000;

export async function writeTable(
  tx: TransactionOps,
  definition: Pick<DatabaseDefinition, "database" | "properties">,
  table: ImportedTable,
): Promise<void> {
  const databaseId = definition.database.id;
  const title = definition.properties.find((p) => p.type === "title");
  const before = new Set(definition.properties.map((p) => p.id));
  const outline = await tx.database.changeSchema({
    databaseId,
    add: table.properties.map((p) => ({ name: p.name, type: p.type, config: p.config })),
    update:
      title && title.name !== table.titleName
        ? [{ property: title.id, name: table.titleName }]
        : [],
  });
  // New properties come last, in the order they were added.
  const added = outline.properties.filter((p) => !before.has(p.id)).map((p) => p.id);
  if (added.length !== table.properties.length)
    throw new Error("The collection's properties changed while importing");
  for (let i = 0; i < table.rows.length; i += ROWS_PER_CALL) {
    const rows = table.rows.slice(i, i + ROWS_PER_CALL).map((row) => {
      const values: Record<string, PropertyValue> = {};
      row.values.forEach((value, j) => {
        if (value !== null) values[added[j]!] = value;
      });
      return { ...(row.title ? { title: row.title } : {}), values };
    });
    if (rows.length) await tx.database.writeRows({ databaseId, rows });
  }
}
