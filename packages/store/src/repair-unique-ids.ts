import { isMisreadKey, renumbered } from "@lydie/runtime";
import type { LockContext } from "@powersync/common";

import { keyPath } from "./rows.ts";

// Gives rows that share a unique id their own (`repairUniqueIds` in @lydie/runtime), once, for a
// local workspace. Not where a folder holds the pages: the files say the numbers there, and only an
// operation reaches them. A cloud workspace's are the server's.
export async function renumberDuplicates(tx: LockContext): Promise<void> {
  if (await tx.getOptional("SELECT 1 FROM file_index LIMIT 1")) return;
  const properties = await tx.getAll<{ databaseId: string; key: string }>(
    `SELECT p.database_id AS databaseId, p.key AS key FROM database_properties p
     JOIN databases b ON b.id = p.database_id AND b.deleted_at IS NULL
     WHERE p.type = 'uniqueId' AND p.deleted_at IS NULL`,
  );
  for (const { databaseId, key } of properties) {
    if (!isMisreadKey(key)) continue;
    const path = keyPath(key);
    const rows = await tx.getAll<{ id: string; n: unknown }>(
      `SELECT id, properties ->> ? AS n FROM documents
       WHERE parent_id = ? AND json_type(properties, ?) = 'integer' ORDER BY created_at, id`,
      [path, databaseId, path],
    );
    // A number is bound as a real, and `2.0` is no unique id to nextUniqueId.
    for (const { id, n } of renumbered(rows))
      await tx.execute(
        "UPDATE documents SET properties = json_set(properties, ?, CAST(? AS INTEGER)) WHERE id = ?",
        [path, n, id],
      );
  }
}
