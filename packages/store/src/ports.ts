import { actorRef, plainStorageError } from "@lydie/contract";
import type { Activity, Document } from "@lydie/contract";
import { linkKey } from "@lydie/runtime";
import type {
  ActivityRead,
  ActivityWrite,
  AttachmentPatch,
  AttachmentsRead,
  AttachmentsWrite,
  BlocksRead,
  BlocksWrite,
  BodiesRead,
  BodiesWrite,
  DatabasePatch,
  DatabasesRead,
  DatabasesWrite,
  Db,
  DbRead,
  DbTx,
  DocPatch,
  DocsRead,
  DocsWrite,
  FavoritesRead,
  FavoritesWrite,
  HistoryRead,
  HistoryWrite,
  LinkRow,
  LinksRead,
  LinksWrite,
  OperationLog,
  PropertyPatch,
  Search,
  ThreadPatch,
  ThreadsRead,
  ThreadsWrite,
  ViewPatch,
  WorkspaceRecord,
  WorkspacesRead,
  WorkspacesWrite,
} from "@lydie/runtime";
import type { CommonPowerSyncDatabase, LockContext } from "@powersync/common";

import type { KeptViews } from "./arranged.ts";
import {
  backlinks,
  blockBacklinks,
  childEntriesSql,
  outgoingLinks,
  pagesWithValue,
  search as searchQuery,
  treeParameters,
  treeSql,
  unlinkedMentions,
  unresolvedLinks,
} from "./queries.ts";
import {
  ACTIVITY_COLUMNS,
  ATTACHMENT_COLUMNS,
  DATABASE_COLUMNS,
  DOCUMENT_COLUMNS,
  documentColumns,
  FAVORITE_COLUMNS,
  HISTORY_COLUMNS,
  keyPath,
  PROPERTY_COLUMNS,
  spaceOf,
  THREAD_COLUMNS,
  toActivity,
  toAttachment,
  toBlock,
  toChildEntry,
  toDatabase,
  toDocument,
  toFavorite,
  toHistoryRow,
  toHistorySession,
  toLinkRow,
  toProperty,
  toThreadRow,
  toTreeEntry,
  toView,
  toWorkspace,
  VIEW_COLUMNS,
} from "./rows.ts";
import { nextUniqueNumber } from "./unique-numbers.ts";
import { peopleOf, runViewQuery } from "./views.ts";

// Writes go to PowerSync's views (never the internal tables) so the same statements work with sync
// on, where PowerSync turns them into upload-queue entries. Views report `rowsAffected` as 0, hence
// `RETURNING` where we need to know whether a row changed. Device-only plain tables (op_history,
// blocks, attachment_uploads) are written directly. Lists of values travel as one JSON parameter
// (`json_each`) so a batch is one statement.

type Row = Record<string, unknown>;

const PATCH_COLUMNS: Record<keyof DocPatch, string> = {
  parentId: "parent_id",
  title: "title",
  sortKey: "sort_key",
  properties: "properties",
  updatedAt: "updated_at",
  deletedAt: "deleted_at",
  updatedBy: "updated_by",
};

const ATTACHMENT_PATCH: Record<keyof AttachmentPatch, string> = {
  deletedAt: "deleted_at",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
};

const THREAD_PATCH: Record<keyof Omit<ThreadPatch, "anchor">, string> = {
  body: "body",
  resolvedAt: "resolved_at",
  resolvedBy: "resolved_by",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
  deletedAt: "deleted_at",
};

const ASCII = /^\p{ASCII}*$/u;
// What unicode61 counts as a token character by default (categories L*, N*, Co), plus the
// combining marks it folds away (remove_diacritics), which stay inside a word.
const TITLE_WORD = /[\p{L}\p{M}\p{N}\p{Co}]+/gu;
const ftsString = (word: string) => `"${word.replaceAll('"', '""')}"`;
const json = (value: unknown) => JSON.stringify(value);

function docsRead(tx: LockContext): DocsRead {
  const one = async (sql: string, params: unknown[]) => {
    const row = await tx.getOptional<Row>(sql, params);
    return row ? toDocument(row) : null;
  };
  const docs: DocsRead = {
    get: (id) => one(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE id = ?`, [id]),
    // A page without a scope is on this device only, or not uploaded yet.
    async editable(ids) {
      if (ids.length === 0) return new Set();
      const rows = await tx.getAll<{ id: string }>(
        `SELECT d.id FROM documents d WHERE d.id IN (SELECT value FROM json_each(?))
         AND (coalesce(d.scope_id, '') = '' OR EXISTS (SELECT 1 FROM access_scope_members a
           WHERE a.scope_id = d.scope_id AND a.level IN ('edit', 'full')))`,
        [json(ids)],
      );
      return new Set(rows.map((r) => r.id));
    },
    async children(workspaceId, parentId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${DOCUMENT_COLUMNS} FROM documents
         WHERE workspace_id = ? AND parent_id IS ? AND (? OR deleted_at IS NULL)
         ORDER BY sort_key, id`,
        [workspaceId, parentId, options?.includeDeleted ? 1 : 0],
      );
      return rows.map(toDocument);
    },
    async childEntries(workspaceId, parentId, options) {
      const rows = await tx.getAll<Row>(childEntriesSql, [
        workspaceId,
        parentId,
        options?.includeDeleted ? 1 : 0,
      ]);
      return rows.map(toChildEntry);
    },
    async descendants(id) {
      const rows = await tx.getAll<Row>(
        `WITH RECURSIVE sub(id) AS (
           SELECT id FROM documents WHERE parent_id = ?
           UNION ALL
           SELECT d.id FROM documents d JOIN sub ON d.parent_id = sub.id
         )
         SELECT ${documentColumns("d")} FROM sub CROSS JOIN documents d ON d.id = sub.id`,
        [id],
      );
      return rows.map(toDocument);
    },
    async ancestors(id) {
      const rows = await tx.getAll<Row>(
        `WITH RECURSIVE up(id, n) AS (
           SELECT parent_id, 1 FROM documents WHERE id = ?
           UNION ALL
           SELECT d.parent_id, up.n + 1 FROM documents d JOIN up ON d.id = up.id WHERE up.n < 1000
         )
         SELECT ${documentColumns("d")} FROM up JOIN documents d ON d.id = up.id ORDER BY up.n`,
        [id],
      );
      return rows.map(toDocument);
    },
    async tree(workspaceId, options) {
      const rows = await tx.getAll<Row>(treeSql(), treeParameters(workspaceId, options));
      return rows.map(toTreeEntry);
    },
    async findAllByLinkKeys(workspaceId, keys) {
      // doc_keys holds lower(trim(title)), indexed. SQLite's lower() only folds ASCII, so the
      // index finds ASCII keys (and titles ending in ".md"); every candidate is checked in JS.
      // Each key's matches come from one statement, in its order.
      const out = new Map<string, Document[]>();
      const collect = (rows: Row[], wanted: ReadonlySet<string>) => {
        for (const d of rows.map(toDocument)) {
          const key = linkKey(d.title);
          if (!wanted.has(key)) continue;
          const list = out.get(key);
          if (list) list.push(d);
          else out.set(key, [d]);
        }
      };
      const ascii = keys.filter((k) => ASCII.test(k));
      if (ascii.length > 0) {
        const rows = await tx.getAll<Row>(
          `SELECT ${documentColumns("d")} FROM doc_keys k JOIN documents d ON d.id = k.doc_id
           WHERE k.workspace_id = ? AND k.key IN (SELECT value FROM json_each(?))
             AND d.deleted_at IS NULL
           ORDER BY d.sort_key, d.id`,
          [workspaceId, json(ascii.flatMap((k) => [k, `${k}.md`]))],
        );
        collect(rows, new Set(ascii));
      }
      // Other keys: search_fts tokenises titles with unicode61, which folds case and diacritics,
      // so every title with this key holds its words. A key without any (only symbols) scans.
      for (const key of keys.filter((k) => !ASCII.test(k))) {
        const words = key.match(TITLE_WORD);
        const rows = words
          ? await tx.getAll<Row>(
              `SELECT ${documentColumns("d")} FROM search_fts f
               JOIN search_map m ON m.rowid = f.rowid JOIN documents d ON d.id = m.doc_id
               WHERE search_fts MATCH ? AND d.workspace_id = ? AND d.deleted_at IS NULL
               ORDER BY d.sort_key, d.id`,
              [`title : (${words.map(ftsString).join(" AND ")})`, workspaceId],
            )
          : await tx.getAll<Row>(
              `SELECT ${DOCUMENT_COLUMNS} FROM documents
               WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_key, id`,
              [workspaceId],
            );
        collect(rows, new Set([key]));
      }
      return out;
    },
    async slotKeys(workspaceId, parentId, anchor, excludeId) {
      const scope = `workspace_id = ? AND parent_id IS ? AND deleted_at IS NULL AND id IS NOT ?`;
      const params = [workspaceId, parentId, excludeId ?? null];
      const key = async (sql: string, extra: unknown[]) =>
        (await tx.getOptional<{ k: string | null }>(sql, [...params, ...extra]))?.k ?? null;
      if ("end" in anchor) {
        return {
          lower: await key(`SELECT max(sort_key) AS k FROM documents WHERE ${scope}`, []),
          upper: null,
        };
      }
      const anchorId = "afterId" in anchor ? anchor.afterId : anchor.beforeId;
      const at = await key(`SELECT sort_key AS k FROM documents WHERE ${scope} AND id = ?`, [
        anchorId,
      ]);
      if (at === null) return null;
      if ("afterId" in anchor) {
        const upper = await key(
          `SELECT min(sort_key) AS k FROM documents WHERE ${scope} AND sort_key > ?`,
          [at],
        );
        return { lower: at, upper };
      }
      const lower = await key(
        `SELECT max(sort_key) AS k FROM documents WHERE ${scope} AND sort_key < ?`,
        [at],
      );
      return { lower, upper: at };
    },
    async spaces(ids) {
      const rows = await tx.getAll<Row>(
        `SELECT id, teamspace_id, private_owner_id FROM documents
         WHERE id IN (SELECT value FROM json_each(?))`,
        [json(ids)],
      );
      return new Map(rows.map((row) => [String(row.id), spaceOf(row)]));
    },
    async withSortKey(workspaceId, parentId, sortKey) {
      const rows = await tx.getAll<Row>(
        `SELECT ${DOCUMENT_COLUMNS} FROM documents
         WHERE workspace_id = ? AND parent_id IS ? AND deleted_at IS NULL AND sort_key = ? ORDER BY id`,
        [workspaceId, parentId, sortKey],
      );
      return rows.map(toDocument);
    },
    async getMany(ids) {
      if (ids.length === 0) return [];
      const rows = await tx.getAll<Row>(
        `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE id IN (SELECT value FROM json_each(?))`,
        [json(ids)],
      );
      return rows.map(toDocument);
    },
    async withPropertyValue(workspaceId, key, value) {
      const q = pagesWithValue(workspaceId, key, value);
      return (await tx.getAll<Row>(q.sql, [...q.parameters])).map(toDocument);
    },
    async trashed(workspaceId, options) {
      // The roots first (limited; doc_props has an index of the trash), then what was deleted together
      // with each, in one statement. CROSS JOIN: from these few, not through every document.
      const rows = await tx.getAll<Row>(
        `WITH RECURSIVE roots AS (
           SELECT d.id, d.deleted_at FROM doc_props d
           LEFT JOIN doc_props p ON p.id = d.parent_id
           WHERE d.workspace_id = ? AND d.deleted_at IS NOT NULL
             AND (p.id IS NULL OR p.deleted_at IS NOT d.deleted_at)
           ORDER BY d.deleted_at DESC, d.id
           LIMIT ?
         ),
         sub(root, id, at) AS (
           SELECT r.id, c.id, r.deleted_at FROM roots r
           CROSS JOIN documents c ON c.parent_id = r.id AND c.deleted_at = r.deleted_at
           UNION ALL
           SELECT sub.root, d.id, sub.at FROM sub
           CROSS JOIN documents d ON d.parent_id = sub.id AND d.deleted_at = sub.at
         ),
         counts AS (SELECT root, count(*) AS n FROM sub GROUP BY root)
         SELECT ${documentColumns("d")}, coalesce(c.n, 0) AS descendant_count
         FROM roots r CROSS JOIN documents d ON d.id = r.id LEFT JOIN counts c ON c.root = r.id
         ORDER BY d.deleted_at DESC, d.id`,
        [workspaceId, options?.limit ?? -1],
      );
      return rows.map((row) => ({
        ...toDocument(row),
        descendantCount: Number(row.descendant_count ?? 0),
      }));
    },
  };
  return docs;
}

function docsWrite(tx: LockContext): DocsWrite {
  return {
    async insert(doc) {
      await tx.execute(
        `INSERT INTO documents (${DOCUMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          doc.id,
          doc.workspaceId,
          doc.parentId,
          doc.title,
          doc.sortKey,
          json(doc.properties),
          doc.createdAt,
          doc.updatedAt,
          doc.deletedAt,
          doc.createdBy ?? null,
          doc.updatedBy ?? null,
        ],
      );
    },
    async insertMany(docs) {
      if (docs.length === 0) return;
      await tx.execute(
        `INSERT INTO documents (${DOCUMENT_COLUMNS})
         SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'parentId', value ->> 'title',
                value ->> 'sortKey', value ->> 'properties', value ->> 'createdAt',
                value ->> 'updatedAt', value ->> 'deletedAt', value ->> 'createdBy',
                value ->> 'updatedBy'
         FROM json_each(?)`,
        [
          json(
            docs.map((d) => ({
              ...d,
              properties: json(d.properties),
              createdBy: d.createdBy ?? null,
              updatedBy: d.updatedBy ?? null,
            })),
          ),
        ],
      );
    },
    async update(id, patch) {
      const entries = Object.entries(patch) as [keyof DocPatch, unknown][];
      if (entries.length === 0) return;
      const sets = entries.map(([key]) => `${PATCH_COLUMNS[key]} = ?`).join(", ");
      const values = entries.map(([key, value]) =>
        key === "properties" ? json(value) : (value ?? null),
      );
      await tx.execute(`UPDATE documents SET ${sets} WHERE id = ?`, [...values, id]);
    },
    async updateMany(updates) {
      if (updates.length === 0) return;
      // One statement per distinct set of columns (bulk property edits share one).
      const groups = new Map<string, { id: string; patch: DocPatch }[]>();
      for (const u of updates) {
        const key = Object.keys(u.patch).sort().join(",");
        const group = groups.get(key);
        if (group) group.push(u);
        else groups.set(key, [u]);
      }
      for (const group of groups.values()) {
        const columns = Object.keys(group[0]!.patch) as (keyof DocPatch)[];
        if (columns.length === 0) continue;
        const sets = columns.map((c) => `${PATCH_COLUMNS[c]} = u.value ->> '$.${c}'`).join(", ");
        const values = group.map((u) => ({
          id: u.id,
          ...Object.fromEntries(
            columns.map((c) => [c, c === "properties" ? json(u.patch[c]) : (u.patch[c] ?? null)]),
          ),
        }));
        await tx.execute(
          `UPDATE documents SET ${sets}
           FROM (SELECT value ->> '$.id' AS id, value FROM json_each(?)) AS u
           WHERE documents.id = u.id`,
          [json(values)],
        );
      }
    },
    async purge(ids) {
      const list = json(ids);
      const each = "(SELECT value FROM json_each(?))";
      await tx.execute(`DELETE FROM database_properties WHERE database_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM database_views WHERE database_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM databases WHERE id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM links WHERE source_id IN ${each}`, [list]);
      await tx.execute(`UPDATE links SET target_id = NULL WHERE target_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM document_bodies WHERE id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM blocks WHERE doc_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM yjs_updates WHERE doc_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM yjs_snapshots WHERE id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM doc_conflicts WHERE id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM document_versions WHERE document_id IN ${each}`, [list]);
      await tx.execute(`DELETE FROM documents WHERE id IN ${each}`, [list]);
    },
  };
}

function bodiesRead(tx: LockContext): BodiesRead {
  return {
    async get(id) {
      const row = await tx.getOptional<{ markdown: string; version: string }>(
        "SELECT markdown, version FROM document_bodies WHERE id = ?",
        [id],
      );
      return row ? { markdown: row.markdown ?? "", version: row.version } : null;
    },
  };
}

function bodiesWrite(tx: LockContext): BodiesWrite {
  return {
    async put(id, workspaceId, body, updatedAt, options) {
      if (options?.words !== undefined)
        await tx.execute("INSERT OR REPLACE INTO search_words(doc_id, words) VALUES (?, ?)", [
          id,
          options.words,
        ]);
      if (!options?.fresh) {
        const updated = await tx.execute(
          `UPDATE document_bodies SET workspace_id = ?, markdown = ?, version = ?, updated_at = ?
           WHERE id = ? RETURNING id`,
          [workspaceId, body.markdown, body.version, updatedAt, id],
        );
        if ((updated.rows?.length ?? 0) > 0) return;
      }
      await tx.execute(
        `INSERT INTO document_bodies (id, workspace_id, markdown, version, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, workspaceId, body.markdown, body.version, updatedAt],
      );
    },
    async putMany(bodies) {
      if (bodies.length === 0) return;
      const rows = json(
        bodies.map((b) => ({
          id: b.id,
          workspaceId: b.workspaceId,
          markdown: b.body.markdown,
          version: b.body.version,
          updatedAt: b.updatedAt,
        })),
      );
      const given = bodies.flatMap(({ id, words }) => (words === undefined ? [] : [{ id, words }]));
      if (given.length > 0)
        await tx.execute(
          `INSERT OR REPLACE INTO search_words(doc_id, words)
           SELECT value ->> 'id', value ->> 'words' FROM json_each(?)`,
          [json(given)],
        );
      // Existing bodies are updated, the others inserted: two statements for any number.
      await tx.execute(
        `UPDATE document_bodies SET workspace_id = u.workspace_id, markdown = u.markdown,
           version = u.version, updated_at = u.updated_at
         FROM (SELECT value ->> 'id' AS id, value ->> 'workspaceId' AS workspace_id,
                 value ->> 'markdown' AS markdown, value ->> 'version' AS version,
                 value ->> 'updatedAt' AS updated_at
               FROM json_each(?)) AS u
         WHERE document_bodies.id = u.id`,
        [rows],
      );
      await tx.execute(
        `INSERT INTO document_bodies (id, workspace_id, markdown, version, updated_at)
         SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'markdown', value ->> 'version',
                value ->> 'updatedAt'
         FROM json_each(?) WHERE value ->> 'id' NOT IN (SELECT id FROM document_bodies)`,
        [rows],
      );
    },
  };
}

const LINK_COLUMNS =
  "id, workspace_id, source_id, target_id, target_ref, target_key, target_heading, target_block_id, source_block_id, kind, syntax, source_property";

function linksRead(tx: LockContext): LinksRead {
  const run = async <T>(q: { sql: string; parameters: readonly unknown[]; map: (r: Row) => T }) =>
    (await tx.getAll<Row>(q.sql, [...q.parameters])).map(q.map);
  return {
    backlinks: (targetId) => run(backlinks(targetId)),
    backlinksPage: (targetId, { limit = -1, offset = 0 }) =>
      run(backlinks(targetId, { limit, offset })),
    blockBacklinks: (targetId, blockId) => run(blockBacklinks(targetId, blockId)),
    async from(sourceId) {
      const rows = await tx.getAll<Row>(`SELECT ${LINK_COLUMNS} FROM links WHERE source_id = ?`, [
        sourceId,
      ]);
      return rows.map(toLinkRow);
    },
    async fromMany(sourceIds) {
      if (sourceIds.length === 0) return [];
      const rows = await tx.getAll<Row>(
        `SELECT ${LINK_COLUMNS} FROM links
         WHERE source_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        [json(sourceIds)],
      );
      return rows.map(toLinkRow);
    },
    async danglingFrom(workspaceId, key) {
      const rows = await tx.getAll<{ source_id: string }>(
        `SELECT DISTINCT source_id FROM links
         WHERE workspace_id = ? AND target_id IS NULL AND target_key = ? ORDER BY source_id`,
        [workspaceId, key],
      );
      return rows.map((row) => row.source_id);
    },
    outgoing: (sourceId) => run(outgoingLinks(sourceId)),
    unresolved: (workspaceId) => run(unresolvedLinks(workspaceId)),
  };
}

export async function linksAround(
  db: Pick<CommonPowerSyncDatabase, "getAll">,
  ids: readonly string[],
): Promise<LinkRow[]> {
  if (ids.length === 0) return [];
  const rows = await db.getAll<Row>(
    `WITH around(id) AS (SELECT value FROM json_each(?))
     SELECT ${LINK_COLUMNS} FROM links WHERE id IN (
       SELECT l.id FROM around CROSS JOIN links l ON l.source_id = around.id
       UNION
       SELECT l.id FROM around CROSS JOIN links l ON l.target_id = around.id
         CROSS JOIN doc_props p ON p.id = l.source_id WHERE p.deleted_at IS NULL
     ) ORDER BY source_id, id`,
    [json(ids)],
  );
  return rows.map(toLinkRow);
}

function linksWrite(tx: LockContext): LinksWrite {
  return {
    async replaceFrom(sourceId, links, options) {
      if (!options?.fresh) await tx.execute("DELETE FROM links WHERE source_id = ?", [sourceId]);
      if (links.length === 0) return;
      await tx.execute(
        `INSERT INTO links (${LINK_COLUMNS})
         SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'sourceId', value ->> 'targetId',
                value ->> 'targetRef', value ->> 'targetKey', value ->> 'targetHeading',
                value ->> 'targetBlockId', value ->> 'sourceBlockId', value ->> 'kind',
                value ->> 'syntax', value ->> 'sourceProperty'
         FROM json_each(?)`,
        [json(links)],
      );
    },
    async replaceFromMany(entries) {
      if (entries.length === 0) return;
      await tx.execute("DELETE FROM links WHERE source_id IN (SELECT value FROM json_each(?))", [
        json(entries.map((e) => e.sourceId)),
      ]);
      const all = entries.flatMap((e) => e.links);
      if (all.length === 0) return;
      await tx.execute(
        `INSERT INTO links (${LINK_COLUMNS})
         SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'sourceId', value ->> 'targetId',
                value ->> 'targetRef', value ->> 'targetKey', value ->> 'targetHeading',
                value ->> 'targetBlockId', value ->> 'sourceBlockId', value ->> 'kind',
                value ->> 'syntax', value ->> 'sourceProperty'
         FROM json_each(?)`,
        [json(all)],
      );
    },
    async resolveDanglingMany(workspaceId, targets) {
      if (targets.length === 0) return;
      const list = json(targets);
      await tx.execute(
        `UPDATE links SET target_id = (
           SELECT value ->> 'targetId' FROM json_each(?) WHERE value ->> 'key' = links.target_key
           ORDER BY key LIMIT 1)
         WHERE workspace_id = ? AND target_id IS NULL
           AND target_key IN (SELECT value ->> 'key' FROM json_each(?))`,
        [list, workspaceId, list],
      );
    },
    async resolveDangling(workspaceId, key, targetId) {
      await tx.execute(
        `UPDATE links SET target_id = ?
         WHERE workspace_id = ? AND target_id IS NULL AND target_key = ?`,
        [targetId, workspaceId, key],
      );
    },
  };
}

function blocks(tx: LockContext): BlocksRead & BlocksWrite {
  return {
    async list(docId) {
      const rows = await tx.getAll<Row>(
        "SELECT doc_id, block_id, type, text, ord FROM blocks WHERE doc_id = ? ORDER BY ord",
        [docId],
      );
      return rows.map(toBlock);
    },
    async replaceFor(docId, workspaceId, list, options) {
      if (!options?.fresh) await tx.execute("DELETE FROM blocks WHERE doc_id = ?", [docId]);
      if (list.length === 0) return;
      // A duplicated ^id keeps its first block, as Obsidian does.
      await tx.execute(
        `INSERT OR IGNORE INTO blocks (doc_id, block_id, workspace_id, type, text, ord)
         SELECT ?, value ->> 'blockId', ?, value ->> 'type', value ->> 'text', value ->> 'order'
         FROM json_each(?)`,
        [docId, workspaceId, json(list)],
      );
    },
    async replaceForMany(entries) {
      if (entries.length === 0) return;
      await tx.execute("DELETE FROM blocks WHERE doc_id IN (SELECT value FROM json_each(?))", [
        json(entries.map((e) => e.docId)),
      ]);
      const all = entries.flatMap((e) =>
        e.blocks.map((b) => ({ ...b, docId: e.docId, workspaceId: e.workspaceId })),
      );
      if (all.length === 0) return;
      await tx.execute(
        `INSERT OR IGNORE INTO blocks (doc_id, block_id, workspace_id, type, text, ord)
         SELECT value ->> 'docId', value ->> 'blockId', value ->> 'workspaceId', value ->> 'type',
                value ->> 'text', value ->> 'order'
         FROM json_each(?)`,
        [json(all)],
      );
    },
  };
}

function attachments(tx: LockContext): AttachmentsRead & AttachmentsWrite {
  return {
    async get(id) {
      const row = await tx.getOptional<Row>(
        `SELECT ${ATTACHMENT_COLUMNS} FROM attachments WHERE id = ?`,
        [id],
      );
      return row ? toAttachment(row) : null;
    },
    async list(workspaceId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${ATTACHMENT_COLUMNS} FROM attachments
         WHERE workspace_id = ? AND (? IS NULL OR document_id = ?) AND (? OR deleted_at IS NULL)
         ORDER BY created_at DESC, id DESC`,
        [
          workspaceId,
          options?.documentId ?? null,
          options?.documentId ?? null,
          options?.includeDeleted ? 1 : 0,
        ],
      );
      return rows.map(toAttachment);
    },
    async countBySha256(sha256) {
      const row = await tx.getOptional<{ n: number }>(
        "SELECT count(*) AS n FROM attachments WHERE sha256 = ?",
        [sha256],
      );
      return Number(row?.n ?? 0);
    },
    async insert(a) {
      await tx.execute(
        `INSERT INTO attachments (${ATTACHMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          a.id,
          a.workspaceId,
          a.documentId,
          a.filename,
          a.contentType,
          a.size,
          a.sha256,
          a.createdAt,
          a.updatedAt,
          a.deletedAt,
          a.createdBy ?? null,
          a.updatedBy ?? null,
        ],
      );
      await tx.execute(
        `INSERT OR IGNORE INTO attachment_uploads (id, state, attempts, updated_at)
         VALUES (?, 'local', 0, ?)`,
        [a.id, a.createdAt],
      );
    },
    async update(id, patch) {
      const entries = Object.entries(patch) as [keyof AttachmentPatch, unknown][];
      if (entries.length === 0) return;
      const sets = entries.map(([key]) => `${ATTACHMENT_PATCH[key]} = ?`).join(", ");
      await tx.execute(`UPDATE attachments SET ${sets} WHERE id = ?`, [
        ...entries.map(([, v]) => v ?? null),
        id,
      ]);
    },
    async purge(id) {
      await tx.execute("DELETE FROM attachments WHERE id = ?", [id]);
      await tx.execute("DELETE FROM attachment_uploads WHERE id = ?", [id]);
    },
  };
}

const WORKSPACE_PATCH = { name: "name", slug: "slug", updatedAt: "updated_at" } as const;

function workspaces(tx: LockContext): WorkspacesRead & WorkspacesWrite {
  return {
    async get(id) {
      const row = await tx.getOptional<Row>(
        "SELECT id, name, slug, image, created_at, updated_at FROM workspaces WHERE id = ?",
        [id],
      );
      return row ? toWorkspaceRecord(row) : null;
    },
    async update(id, patch) {
      const sets = (Object.entries(patch) as [keyof typeof WORKSPACE_PATCH, unknown][]).map(
        ([key, value]) => [WORKSPACE_PATCH[key], value] as const,
      );
      if (sets.length === 0) return;
      await tx.execute(
        `UPDATE workspaces SET ${sets.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`,
        [...sets.map(([, value]) => value), id],
      );
    },
  };
}

function toWorkspaceRecord(row: Row): WorkspaceRecord {
  const at = typeof row.created_at === "string" ? row.created_at : "";
  return {
    ...toWorkspace(row),
    createdAt: at,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : at,
  };
}

function threads(tx: LockContext): ThreadsRead & ThreadsWrite {
  return {
    async get(id) {
      const row = await tx.getOptional<Row>(`SELECT ${THREAD_COLUMNS} FROM threads WHERE id = ?`, [
        id,
      ]);
      return row ? toThreadRow(row) : null;
    },
    async list(documentId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${THREAD_COLUMNS} FROM threads
         WHERE document_id = ? AND (? OR deleted_at IS NULL)
         ORDER BY created_at, id`,
        [documentId, options?.includeDeleted ? 1 : 0],
      );
      return rows.map(toThreadRow);
    },
    async insert(t) {
      await tx.execute(
        `INSERT INTO threads (${THREAD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id,
          t.workspaceId,
          t.documentId,
          t.parentId,
          t.kind,
          t.body,
          t.anchor?.quote ?? null,
          t.anchor?.prefix ?? null,
          t.anchor?.suffix ?? null,
          t.resolvedAt,
          t.resolvedBy,
          t.sessionId,
          t.createdAt,
          t.updatedAt,
          t.deletedAt,
          t.createdBy,
          t.updatedBy,
        ],
      );
    },
    async update(id, patch) {
      const { anchor, ...rest } = patch;
      const sets: [string, unknown][] = (
        Object.entries(rest) as [keyof typeof THREAD_PATCH, unknown][]
      ).map(([key, value]) => [THREAD_PATCH[key], value ?? null]);
      if (anchor !== undefined) {
        sets.push(
          ["quote", anchor?.quote ?? null],
          ["quote_prefix", anchor?.prefix ?? null],
          ["quote_suffix", anchor?.suffix ?? null],
        );
      }
      if (sets.length === 0) return;
      await tx.execute(
        `UPDATE threads SET ${sets.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`,
        [...sets.map(([, value]) => value), id],
      );
    },
    async purgeFor(documentIds) {
      if (documentIds.length === 0) return;
      await tx.execute(
        "DELETE FROM threads WHERE document_id IN (SELECT value FROM json_each(?))",
        [json(documentIds)],
      );
    },
  };
}

// The table holds one person's favorites: a hosted database is per user and its stream sends that
// user's only; a local one has one person.
function favorites(tx: LockContext): FavoritesRead & FavoritesWrite {
  return {
    async get(documentId) {
      const row = await tx.getOptional<Row>(
        `SELECT ${FAVORITE_COLUMNS} FROM favorites WHERE document_id = ? ORDER BY id LIMIT 1`,
        [documentId],
      );
      return row ? toFavorite(row) : null;
    },
    async list(workspaceId) {
      const rows = await tx.getAll<Row>(
        `SELECT ${FAVORITE_COLUMNS} FROM favorites WHERE workspace_id = ? ORDER BY id`,
        [workspaceId],
      );
      return rows.map(toFavorite);
    },
    async insert(f) {
      await tx.execute(`INSERT INTO favorites (${FAVORITE_COLUMNS}) VALUES (?, ?, ?, ?)`, [
        f.id,
        f.workspaceId,
        f.documentId,
        f.createdAt,
      ]);
    },
    async remove(documentId) {
      await tx.execute("DELETE FROM favorites WHERE document_id = ?", [documentId]);
    },
    async purgeFor(documentIds) {
      if (documentIds.length === 0) return;
      await tx.execute(
        "DELETE FROM favorites WHERE document_id IN (SELECT value FROM json_each(?))",
        [json(documentIds)],
      );
    },
  };
}

const DATABASE_PATCH: Record<keyof DatabasePatch, string> = {
  config: "config",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
  deletedAt: "deleted_at",
};
const PROPERTY_PATCH: Record<keyof PropertyPatch, string> = {
  name: "name",
  type: "type",
  key: "key",
  config: "config",
  sortKey: "sort_key",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
  deletedAt: "deleted_at",
};
const VIEW_PATCH: Record<keyof ViewPatch, string> = {
  name: "name",
  type: "type",
  config: "config",
  sortKey: "sort_key",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
  deletedAt: "deleted_at",
};

async function patchRow(
  tx: LockContext,
  table: string,
  columns: Record<string, string>,
  id: string,
  patch: Record<string, unknown>,
) {
  const entries = Object.entries(patch);
  if (entries.length === 0) return;
  const sets = entries.map(([key]) => `${columns[key]} = ?`).join(", ");
  const values = entries.map(([key, value]) => (key === "config" ? json(value) : (value ?? null)));
  await tx.execute(`UPDATE ${table} SET ${sets} WHERE id = ?`, [...values, id]);
}

function databases(tx: LockContext, kept?: KeptViews): DatabasesRead & DatabasesWrite {
  const live = (includeDeleted?: boolean) => (includeDeleted ? "" : "AND deleted_at IS NULL");
  return {
    async get(id) {
      const row = await tx.getOptional<Row>(
        `SELECT ${DATABASE_COLUMNS} FROM databases WHERE id = ?`,
        [id],
      );
      return row ? toDatabase(row) : null;
    },
    async list(workspaceId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${DATABASE_COLUMNS} FROM databases WHERE workspace_id = ? ${live(options?.includeDeleted)} ORDER BY id`,
        [workspaceId],
      );
      return rows.map(toDatabase);
    },
    async properties(databaseId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${PROPERTY_COLUMNS} FROM database_properties WHERE database_id = ? ${live(options?.includeDeleted)}
         ORDER BY sort_key, id`,
        [databaseId],
      );
      return rows.map(toProperty);
    },
    async property(id) {
      const row = await tx.getOptional<Row>(
        `SELECT ${PROPERTY_COLUMNS} FROM database_properties WHERE id = ?`,
        [id],
      );
      return row ? toProperty(row) : null;
    },
    async views(databaseId, options) {
      const rows = await tx.getAll<Row>(
        `SELECT ${VIEW_COLUMNS} FROM database_views WHERE database_id = ? ${live(options?.includeDeleted)}
         ORDER BY sort_key, id`,
        [databaseId],
      );
      return rows.map(toView);
    },
    async view(id) {
      const row = await tx.getOptional<Row>(
        `SELECT ${VIEW_COLUMNS} FROM database_views WHERE id = ?`,
        [id],
      );
      return row ? toView(row) : null;
    },
    people: (workspaceId) => peopleOf((sql, params) => tx.getAll<Row>(sql, params), workspaceId),
    query: (q) =>
      runViewQuery((sql, params) => tx.getAll<Row>(sql, params), q, kept ? { kept } : {}),
    async insert(d) {
      await tx.execute(
        `INSERT INTO databases (${DATABASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          d.id,
          d.workspaceId,
          json(d.config),
          d.createdAt,
          d.updatedAt,
          d.deletedAt,
          d.createdBy ?? null,
          d.updatedBy ?? null,
        ],
      );
    },
    update: (id, patch) => patchRow(tx, "databases", DATABASE_PATCH, id, patch),
    async insertProperty(p) {
      await tx.execute(
        `INSERT INTO database_properties (${PROPERTY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          p.id,
          p.workspaceId,
          p.databaseId,
          p.name,
          p.type,
          p.key,
          json(p.config),
          p.sortKey,
          p.createdAt,
          p.updatedAt,
          p.deletedAt,
          p.createdBy ?? null,
          p.updatedBy ?? null,
        ],
      );
    },
    updateProperty: (id, patch) => patchRow(tx, "database_properties", PROPERTY_PATCH, id, patch),
    async insertView(v) {
      await tx.execute(
        `INSERT INTO database_views (${VIEW_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.workspaceId,
          v.databaseId,
          v.name,
          v.type,
          json(v.config),
          v.sortKey,
          v.createdAt,
          v.updatedAt,
          v.deletedAt,
          v.createdBy ?? null,
          v.updatedBy ?? null,
        ],
      );
    },
    updateView: (id, patch) => patchRow(tx, "database_views", VIEW_PATCH, id, patch),
    column: (databaseId, key, limit = -1) =>
      tx.getAll<{ id: string; value: string }>(
        `SELECT id, props -> ? AS value FROM doc_props
         WHERE parent_id = ? AND deleted_at IS NULL AND props -> ? NOT IN ('null', '""', '[]')
         ORDER BY id LIMIT ?`,
        [keyPath(key), databaseId, keyPath(key), limit],
      ),
    nextUniqueId: (databaseId, key) => nextUniqueNumber(tx, databaseId, key),
  };
}

function history(tx: LockContext): HistoryRead & HistoryWrite {
  return {
    async list({ sessionId, afterId, includeUndone, limit }) {
      const rows = await tx.getAll<Row>(
        `SELECT ${HISTORY_COLUMNS} FROM op_history
         WHERE (? IS NULL OR session_id = ?) AND (? IS NULL OR id > ?) AND (? OR undone_at IS NULL)
         ORDER BY id LIMIT ?`,
        [
          sessionId ?? null,
          sessionId ?? null,
          afterId ?? null,
          afterId ?? null,
          includeUndone ? 1 : 0,
          limit ?? -1,
        ],
      );
      return rows.map(toHistoryRow);
    },
    async sessions({ workspaceId, limit }) {
      const rows = await tx.getAll<Row>(
        `SELECT g.session_id, f.actor, f.workspace_id, g.first_at, g.last_at, g.count, g.undone_count
         FROM (
           SELECT session_id, min(id) AS first_id, min(created_at) AS first_at,
                  max(created_at) AS last_at, count(*) AS count,
                  sum(undone_at IS NOT NULL) AS undone_count
           FROM op_history
           WHERE session_id IS NOT NULL AND (? IS NULL OR workspace_id = ?)
           GROUP BY session_id
         ) g
         JOIN op_history f ON f.id = g.first_id
         ORDER BY g.last_at DESC, g.first_id DESC
         LIMIT ?`,
        [workspaceId ?? null, workspaceId ?? null, limit],
      );
      return rows.map(toHistorySession);
    },
    async append(e) {
      await tx.execute(
        `INSERT INTO op_history (${HISTORY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          e.id,
          e.operation,
          json(e.input),
          e.inverse === null ? null : json(e.inverse),
          json(e.touches),
          json(e.actor),
          e.sessionId,
          e.groupId,
          e.scope,
          e.workspaceId,
          e.createdAt,
          e.undoneAt,
        ],
      );
    },
    async markUndone(ids, at) {
      if (ids.length === 0) return;
      await tx.execute(
        "UPDATE op_history SET undone_at = ? WHERE id IN (SELECT value FROM json_each(?))",
        [at, json(ids)],
      );
    },
  };
}

function activity(tx: LockContext): ActivityRead & ActivityWrite {
  return {
    async list({ workspaceId, limit, after, actors, types, targetId, sessionId, search }) {
      const rows = await tx.getAll<Row>(
        `SELECT ${ACTIVITY_COLUMNS} FROM activity
         WHERE workspace_id = ?
           AND (? IS NULL OR last_at < ? OR (last_at = ? AND id < ?))
           AND (? IS NULL OR actor_ref IN (SELECT value FROM json_each(?)))
           AND (? IS NULL OR type IN (SELECT value FROM json_each(?)))
           AND (? IS NULL OR target_id = ?)
           AND (? IS NULL OR session_id = ?)
           AND (? IS NULL OR instr(lower(coalesce(target_title, '')), lower(?)) > 0)
         ORDER BY last_at DESC, id DESC
         LIMIT ?`,
        [
          workspaceId,
          after?.lastAt ?? null,
          after?.lastAt ?? null,
          after?.lastAt ?? null,
          after?.id ?? null,
          ...pair(actors ? json(actors) : null),
          ...pair(types ? json(types) : null),
          ...pair(targetId ?? null),
          ...pair(sessionId ?? null),
          ...pair(search ?? null),
          limit,
        ],
      );
      return rows.map(toActivity);
    },
    async latest({ workspaceId, actor, sessionId, type, targetId }) {
      // Without statistics SQLite prefers activity_recent, which satisfies the ORDER BY but walks
      // the workspace's whole log for a target with no rows yet (every new document).
      const row = await tx.getOptional<Row>(
        `SELECT ${ACTIVITY_COLUMNS} FROM activity INDEXED BY activity_key
         WHERE workspace_id = ? AND target_id = ? AND type = ? AND actor_ref = ? AND session_id IS ?
         ORDER BY last_at DESC, id DESC
         LIMIT 1`,
        [workspaceId, targetId, type, actor, sessionId],
      );
      return row ? toActivity(row) : null;
    },
    async latestMany(keys) {
      if (keys.length === 0) return [];
      const rows = await tx.getAll<Row>(
        `SELECT ${ACTIVITY_COLUMNS} FROM activity WHERE id IN (
           SELECT (
             SELECT a.id FROM activity a INDEXED BY activity_key
             WHERE a.workspace_id = k.value ->> 'workspaceId' AND a.target_id = k.value ->> 'targetId'
               AND a.type = k.value ->> 'type' AND a.actor_ref = k.value ->> 'actor'
               AND a.session_id IS k.value ->> 'sessionId'
             ORDER BY a.last_at DESC, a.id DESC
             LIMIT 1)
           FROM json_each(?) k)`,
        [json(keys)],
      );
      return rows.map(toActivity);
    },
    async insert(a) {
      await tx.execute(
        `INSERT INTO activity (${ACTIVITY_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        activityValues(a),
      );
    },
    async insertMany(list) {
      if (list.length === 0) return;
      await tx.execute(
        `INSERT INTO activity (${ACTIVITY_COLUMNS})
         SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5,
                value ->> 6, value ->> 7, value ->> 8, value ->> 9, value ->> 10, value ->> 11
         FROM json_each(?)`,
        [json(list.map(activityValues))],
      );
    },
    async update(id, patch) {
      await tx.execute(
        "UPDATE activity SET count = ?, last_at = ?, target_title = ?, data = ? WHERE id = ?",
        [patch.count, patch.lastAt, patch.targetTitle, json(patch.data), id],
      );
    },
    async updateMany(updates) {
      if (updates.length === 0) return;
      await tx.execute(
        `UPDATE activity SET count = u.value ->> 1, last_at = u.value ->> 2,
           target_title = u.value ->> 3, data = u.value ->> 4
         FROM json_each(?) AS u WHERE activity.id = u.value ->> 0`,
        [
          json(
            updates.map(({ id, patch }) => [
              id,
              patch.count,
              patch.lastAt,
              patch.targetTitle,
              json(patch.data),
            ]),
          ),
        ],
      );
    },
  };
}

function activityValues(a: Activity): unknown[] {
  return [
    a.id,
    a.workspaceId,
    json(a.actor),
    actorRef(a.actor),
    a.sessionId,
    a.type,
    a.targetId,
    a.targetTitle,
    json(a.data),
    a.count,
    a.firstAt,
    a.lastAt,
  ];
}

const pair = <T>(value: T): [T, T] => [value, value];

function operationLog(tx: LockContext, enabled: boolean): OperationLog {
  return {
    async append(entry, title) {
      // Without a sync peer nothing would ever take entries off the queue (LYD-169).
      if (!enabled) return;
      await tx.execute(
        `INSERT INTO operation_log (id, operation, input, actor, session_id, workspace_id, created_at, version, title)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          entry.operation,
          json(entry.input),
          json(entry.actor),
          entry.sessionId ?? null,
          entry.workspaceId,
          entry.createdAt,
          entry.version,
          title,
        ],
      );
    },
  };
}

function readApi(tx: LockContext, kept?: KeptViews): DbRead {
  return {
    docs: docsRead(tx),
    bodies: bodiesRead(tx),
    links: linksRead(tx),
    blocks: blocks(tx),
    attachments: attachments(tx),
    threads: threads(tx),
    favorites: favorites(tx),
    history: history(tx),
    activity: activity(tx),
    databases: databases(tx, kept),
    workspaces: workspaces(tx),
    search: createSearchPort(tx),
  };
}

export type DbPortOptions = {
  // Append applied operations to the upload queue (`operation_log`). Default true; a local-only
  // store (no sync peer, `mode: "local"`) turns it off.
  uploadQueue?: boolean;
  // Views read before. For reads only: what a write sees may be rolled back.
  kept?: KeptViews;
};

// The SQL transaction behind a `DbTx`, for what only the store knows of.
export const sqlOf = new WeakMap<DbTx, LockContext>();

export function createDbPort(db: CommonPowerSyncDatabase, options: DbPortOptions = {}): Db {
  const uploadQueue = options.uploadQueue ?? true;
  return {
    read: (fn) => db.readTransaction((tx) => fn(readApi(tx, options.kept))),
    write: (fn) => {
      const written = db.writeTransaction((tx) => {
        let savepoints = 0;
        const api: DbTx = {
          docs: { ...docsRead(tx), ...docsWrite(tx) },
          bodies: { ...bodiesRead(tx), ...bodiesWrite(tx) },
          links: { ...linksRead(tx), ...linksWrite(tx) },
          blocks: blocks(tx),
          attachments: attachments(tx),
          threads: threads(tx),
          favorites: favorites(tx),
          history: history(tx),
          activity: activity(tx),
          databases: databases(tx),
          workspaces: workspaces(tx),
          search: createSearchPort(tx),
          oplog: operationLog(tx, uploadQueue),
          async savepoint(inner) {
            const name = `lydie_sp_${++savepoints}`;
            await tx.execute(`SAVEPOINT ${name}`);
            try {
              const result = await inner();
              await tx.execute(`RELEASE ${name}`);
              return result;
            } catch (error) {
              await tx.execute(`ROLLBACK TO ${name}`);
              await tx.execute(`RELEASE ${name}`);
              throw error;
            }
          },
        };
        sqlOf.set(api, tx);
        return fn(api);
      });
      return written.catch((error: unknown) => {
        throw plainStorageError(error);
      });
    },
  };
}

// Over the database, or over one transaction (`LockContext`), which queries run in.
export function createSearchPort(db: Pick<CommonPowerSyncDatabase, "getAll">): Search {
  const run = async <T>(q: { sql: string; parameters: readonly unknown[]; map: (r: Row) => T }) =>
    (await db.getAll<Row>(q.sql, [...q.parameters])).map(q.map);
  return {
    query: ({ workspaceId, query, limit }) => run(searchQuery(workspaceId, query, { limit })),
    mentions: ({ workspaceId, targetId, phrases, limit }) =>
      run(unlinkedMentions(workspaceId, targetId, phrases, { limit })),
  };
}
