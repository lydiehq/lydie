// The words of hosted pages whose text this device has only as Yjs updates, for searching offline.
// Tables of its own, made when first used: `search_fts` follows `document_bodies`, and a body there
// would look to the runtime like the page's Markdown.
import type { SearchHit } from "@lydie/contract";
import type { CommonPowerSyncDatabase, LockContext } from "@powersync/common";

import { toFtsQuery } from "./queries.ts";

export type PageTexts = {
  // Replaces the page's words. Over `maxPages` those stored longest ago go.
  put(documentId: string, text: string): Promise<void>;
  remove(documentId: string): Promise<void>;
  indexed(): Promise<string[]>;
  // Live pages of the workspace with every word of the query in their text.
  search(workspaceId: string, query: string, options?: { limit?: number }): Promise<SearchHit[]>;
};

export function createPageTexts(
  db: CommonPowerSyncDatabase,
  options: { maxPages?: number } = {},
): PageTexts {
  const maxPages = options.maxPages ?? 1000;
  let made: Promise<void> | null = null;
  const ready = () =>
    (made ??= db
      .writeTransaction(async (tx) => {
        await tx.execute(
          "CREATE TABLE IF NOT EXISTS page_text_map (rowid INTEGER PRIMARY KEY, doc_id TEXT NOT NULL UNIQUE)",
        );
        await tx.execute(
          `CREATE VIRTUAL TABLE IF NOT EXISTS page_text_fts USING fts5(
             body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
        );
      })
      .catch((error: unknown) => {
        made = null;
        throw error;
      }));

  async function drop(tx: LockContext, rows: string, parameters: (string | number)[]) {
    await tx.execute(`DELETE FROM page_text_fts WHERE rowid IN (${rows})`, parameters);
    await tx.execute(`DELETE FROM page_text_map WHERE rowid IN (${rows})`, parameters);
  }
  const ONE = "SELECT rowid FROM page_text_map WHERE doc_id = ?";

  return {
    async put(documentId, text) {
      await ready();
      await db.writeTransaction(async (tx) => {
        await drop(tx, ONE, [documentId]);
        // A new row is the newest: rowids only grow while the newest is not the one replaced.
        await tx.execute("INSERT INTO page_text_map(doc_id) VALUES (?)", [documentId]);
        await tx.execute(`INSERT INTO page_text_fts(rowid, body) VALUES ((${ONE}), ?)`, [
          documentId,
          text,
        ]);
        await drop(tx, "SELECT rowid FROM page_text_map ORDER BY rowid DESC LIMIT -1 OFFSET ?", [
          maxPages,
        ]);
      });
    },
    async remove(documentId) {
      await ready();
      await db.writeTransaction((tx) => drop(tx, ONE, [documentId]));
    },
    async indexed() {
      await ready();
      const rows = await db.getAll<{ id: string }>("SELECT doc_id AS id FROM page_text_map");
      return rows.map(({ id }) => id);
    },
    async search(workspaceId, query, { limit = 20 } = {}) {
      const match = toFtsQuery(query);
      if (!match) return [];
      await ready();
      return db.getAll<SearchHit>(
        `SELECT d.id AS id, d.title AS title,
                snippet(page_text_fts, 0, '<mark>', '</mark>', '…', 16) AS snippet,
                bm25(page_text_fts) AS score
         FROM page_text_fts
         JOIN page_text_map m ON m.rowid = page_text_fts.rowid
         JOIN documents d ON d.id = m.doc_id
         WHERE page_text_fts MATCH ? AND d.workspace_id = ? AND d.deleted_at IS NULL
         ORDER BY score, d.id LIMIT ?`,
        [match, workspaceId, limit],
      );
    },
  };
}
