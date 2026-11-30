// Snapshot version history in the database: the `VersionStore` behind @lydie/runtime's
// `createSnapshotVersions` for a workspace that has no folder to keep files beside (the browser's
// own workspace). One row per version in `document_versions` (migration 12): the record as JSON
// and the body as plain text, as the folder's files keep them. Device-only, never synced.
//
// The runtime calls version history outside its transactions, so each method here runs its own.
import type { VersionRecord, VersionStore } from "@lydie/runtime";
import type { CommonPowerSyncDatabase } from "@powersync/common";

type Row = { id: string; ord: number; meta: string };

export function createVersionStore(db: CommonPowerSyncDatabase): VersionStore {
  return {
    async list(documentId) {
      const rows = await db.getAll<{ meta: string }>(
        "SELECT meta FROM document_versions WHERE document_id = ? ORDER BY ord",
        [documentId],
      );
      return rows.map((r) => JSON.parse(r.meta) as VersionRecord);
    },

    async read(documentId, versionId) {
      const row = await db.getOptional<{ markdown: string }>(
        "SELECT markdown FROM document_versions WHERE document_id = ? AND id = ?",
        [documentId, versionId],
      );
      return row?.markdown ?? null;
    },

    // Writes only what changed: a save while one author keeps editing rewrites the newest version
    // alone. Versions keep the order they were first saved in (`ord`), unless `records` reorders
    // them.
    async save(documentId, records, contents) {
      await db.writeTransaction(async (tx) => {
        const kept = records.map((r) => r.id);
        await tx.execute(
          `DELETE FROM document_versions WHERE document_id = ?
             AND id NOT IN (SELECT value FROM json_each(?))`,
          [documentId, JSON.stringify(kept)],
        );
        if (records.length === 0) return;
        const stored = new Map(
          (
            await tx.getAll<Row>(
              "SELECT id, ord, meta FROM document_versions WHERE document_id = ?",
              [documentId],
            )
          ).map((r) => [r.id, r]),
        );
        let last = -1;
        let ordered = true;
        for (const id of kept) {
          const row = stored.get(id);
          if (!row) continue;
          if (row.ord <= last) ordered = false;
          last = row.ord;
        }
        let next = Math.max(-1, ...[...stored.values()].map((r) => r.ord)) + 1;
        for (const [i, record] of records.entries()) {
          const row = stored.get(record.id);
          const ord = !ordered ? i : (row?.ord ?? next++);
          const meta = JSON.stringify(record);
          const markdown = contents[record.id];
          if (!row) {
            // A version saved without its text would have nothing to show: skip it.
            if (markdown === undefined) continue;
            await tx.execute(
              `INSERT INTO document_versions (id, document_id, ord, meta, markdown)
               VALUES (?, ?, ?, ?, ?)`,
              [record.id, documentId, ord, meta, markdown],
            );
          } else if (markdown !== undefined) {
            await tx.execute(
              "UPDATE document_versions SET ord = ?, meta = ?, markdown = ? WHERE id = ?",
              [ord, meta, markdown, record.id],
            );
          } else if (row.ord !== ord || row.meta !== meta) {
            await tx.execute("UPDATE document_versions SET ord = ?, meta = ? WHERE id = ?", [
              ord,
              meta,
              record.id,
            ]);
          }
        }
      });
    },
  };
}
