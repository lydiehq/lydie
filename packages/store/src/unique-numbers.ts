// The numbers that rows have under each unique id property, in order, so that the next one is found without
// reading every row. Triggers on PowerSync's own tables keep them: whatever writes a row (an operation,
// its undo, a repair, sync) is counted, and a row that is purged or leaves no longer is.
import type { LockContext } from "@powersync/common";

import { keyPath } from "./rows.ts";

type Tables = { documents: string; properties: string };

const field = (row: string, name: string) => `json_extract(${row}.data, '$.${name}')`;

// Upserts, as the other triggers write (derived.ts).
const add = (from: string) =>
  `INSERT INTO unique_numbers (database_id, key, n, document_id) ${from}
   ON CONFLICT (database_id, key, n, document_id) DO NOTHING;`;

const ofRow = (row: "NEW" | "OLD") =>
  `SELECT k.database_id, k.key, json_extract(${field(row, "properties")}, k.path) AS n, ${row}.id
   FROM unique_keys k WHERE k.database_id = ${field(row, "parent_id")}
     AND json_type(${field(row, "properties")}, k.path) = 'integer'`;

const addRow = add(ofRow("NEW"));
const removeRow = `DELETE FROM unique_numbers
  WHERE (database_id, key, n, document_id) IN (${ofRow("OLD")});`;

// Every number of one key again, from the rows that are there.
const recount = (row: "NEW" | "OLD") => `
  DELETE FROM unique_numbers
  WHERE database_id = ${field(row, "database_id")} AND key = ${field(row, "key")};
  ${add(`SELECT DISTINCT k.database_id, k.key, d.props ->> k.path, d.id
    FROM unique_keys k CROSS JOIN doc_props d ON d.parent_id = k.database_id
    WHERE k.database_id = ${field(row, "database_id")} AND k.key = ${field(row, "key")}
      AND json_type(d.props, k.path) = 'integer'`)}`;
const forget = "DELETE FROM unique_keys WHERE property_id = OLD.id;";
const remember = `
  INSERT INTO unique_keys (property_id, database_id, key, path)
  SELECT NEW.id, ${field("NEW", "database_id")}, ${field("NEW", "key")},
         '$.' || json_quote(${field("NEW", "key")})
  WHERE ${field("NEW", "type")} = 'uniqueId'
  ON CONFLICT (property_id) DO UPDATE
    SET database_id = excluded.database_id, key = excluded.key, path = excluded.path;`;
const isUnique = (row: string) => `${field(row, "type")} = 'uniqueId'`;

export async function createUniqueNumbers(
  tx: LockContext,
  { documents, properties }: Tables,
): Promise<void> {
  await tx.execute(
    `CREATE TABLE IF NOT EXISTS unique_keys (property_id TEXT PRIMARY KEY, database_id TEXT NOT NULL,
       key TEXT NOT NULL, path TEXT NOT NULL) WITHOUT ROWID`,
  );
  await tx.execute(
    "CREATE INDEX IF NOT EXISTS unique_keys_database ON unique_keys (database_id, key)",
  );
  await tx.execute(
    `CREATE TABLE IF NOT EXISTS unique_numbers (database_id TEXT NOT NULL, key TEXT NOT NULL,
       n INTEGER NOT NULL, document_id TEXT NOT NULL,
       PRIMARY KEY (database_id, key, n, document_id)) WITHOUT ROWID`,
  );
  await tx.execute("DELETE FROM unique_numbers");
  await tx.execute("DELETE FROM unique_keys");
  await tx.execute(
    `INSERT INTO unique_keys (property_id, database_id, key, path)
     SELECT id, database_id, key, '$.' || json_quote(key) FROM database_properties
     WHERE type = 'uniqueId'`,
  );
  // From the rows: what is derived of them may not have been made yet.
  await tx.execute(
    `INSERT INTO unique_numbers (database_id, key, n, document_id)
     SELECT DISTINCT k.database_id, k.key, json_extract(d.properties, k.path), d.id
     FROM unique_keys k CROSS JOIN documents d ON d.parent_id = k.database_id
     WHERE json_type(d.properties, k.path) = 'integer'`,
  );
  const hasKeys = (row: string) =>
    `EXISTS (SELECT 1 FROM unique_keys WHERE database_id = ${field(row, "parent_id")})`;
  for (const [name, sql] of [
    [
      "lydie_number_doc_insert",
      `AFTER INSERT ON ${documents} WHEN ${hasKeys("NEW")} BEGIN ${addRow} END`,
    ],
    [
      "lydie_number_doc_update",
      `AFTER UPDATE ON ${documents}
       WHEN OLD.data IS NOT NEW.data AND (${hasKeys("OLD")} OR ${hasKeys("NEW")})
       BEGIN ${removeRow} ${addRow} END`,
    ],
    [
      "lydie_number_doc_delete",
      `AFTER DELETE ON ${documents} WHEN ${hasKeys("OLD")} BEGIN ${removeRow} END`,
    ],
    [
      "lydie_number_key_insert",
      `AFTER INSERT ON ${properties} WHEN ${isUnique("NEW")} BEGIN ${remember} ${recount("NEW")} END`,
    ],
    [
      "lydie_number_key_update",
      `AFTER UPDATE ON ${properties}
       WHEN (${isUnique("OLD")} OR ${isUnique("NEW")})
         AND (${["type", "key", "database_id"].map((name) => `${field("OLD", name)} IS NOT ${field("NEW", name)}`).join(" OR ")})
       BEGIN ${forget} ${remember} ${recount("OLD")} ${recount("NEW")} END`,
    ],
    [
      "lydie_number_key_delete",
      `AFTER DELETE ON ${properties} WHEN ${isUnique("OLD")} BEGIN ${forget} ${recount("OLD")} END`,
    ],
  ] as const) {
    await tx.execute(`DROP TRIGGER IF EXISTS ${name}`);
    await tx.execute(`CREATE TRIGGER ${name} ${sql}`);
  }
}

// One more than the largest number any row has, trashed ones included.
export async function nextUniqueNumber(
  tx: LockContext,
  databaseId: string,
  key: string,
): Promise<number> {
  const path = keyPath(key);
  // A key that is no unique id property's is not kept.
  const row = await tx.getOptional<{ n: number | null }>(
    `SELECT CASE WHEN EXISTS (SELECT 1 FROM unique_keys WHERE database_id = ? AND key = ?)
       THEN (SELECT max(n) FROM unique_numbers WHERE database_id = ? AND key = ?)
       ELSE (SELECT max(props ->> ?) FROM doc_props
             WHERE parent_id = ? AND json_type(props, ?) = 'integer') END AS n`,
    [databaseId, key, databaseId, key, path, databaseId, path],
  );
  return Math.max(1, Number(row?.n ?? 0) + 1);
}
