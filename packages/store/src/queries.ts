import { splitUniqueId, UNIQUE_ID_SCORE } from "@lydie/contract";
import type {
  Attachment,
  Backlink,
  ChildEntry,
  Database,
  DatabaseProperty,
  DatabaseView,
  Document,
  DocumentAccess,
  DocumentBody,
  DocumentGrantRow,
  Favorite,
  OutgoingLink,
  PageStanding,
  PublicAccess,
  PublicPageRow,
  SearchHit,
  TeamspaceMemberRow,
  TeamspaceRow,
  ThreadRow,
  TreeEntry,
  UnlinkedMention,
  UnresolvedLink,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "@lydie/contract";
import { asciiLower, isShortSearch, queryTrigrams, SIMILAR_TITLE } from "@lydie/runtime";

import {
  ATTACHMENT_COLUMNS,
  DATABASE_COLUMNS,
  DOCUMENT_COLUMNS,
  documentColumns,
  FAVORITE_COLUMNS,
  PROPERTY_COLUMNS,
  spaceOf,
  THREAD_COLUMNS,
  toAttachment,
  toBacklink,
  toChildEntry,
  toDatabase,
  toDocument,
  toDocumentAccess,
  toDocWithBody,
  toFavorite,
  toGrant,
  toMention,
  toOutgoingLink,
  toPageCopy,
  toProperty,
  toPublicAccess,
  toPublicPage,
  toSearchHit,
  toTeamspace,
  toTeamspaceMember,
  toThreadRow,
  toTreeEntry,
  toUnresolvedLink,
  toView,
  toWorkspace,
  toWorkspaceMember,
  VIEW_COLUMNS,
} from "./rows.ts";
import type { DocWithBody, PageCopy } from "./rows.ts";

// A domain query: SQL, parameters and a row mapper. The same descriptor runs once (`store.query`),
// and as a live query (`store.live`).
export type StoreQuery<T> = {
  readonly name: string;
  readonly sql: string;
  readonly parameters: readonly (string | number | null)[];
  readonly map: (row: Record<string, unknown>) => T;
  // Identity of a result row, so watched queries keep unchanged rows as the same object.
  readonly key: (row: T) => string;
  // Every table whose changes re-run the query, by its schema name. A table missing here leaves the
  // query stale. Tables that triggers write report no changes: name the ones they are derived from.
  readonly tables: readonly string[];
  // When only `guard.tables` changed, a live query reads this first and re-runs only if its value
  // moved: per-document and per-parent change counters (doc_versions, doc_parent_versions), so
  // typing in one note does not re-run every open query that reads `documents`.
  readonly guard?: Guard;
  // What a row holds, for keeping unchanged rows as the same object. Default: its JSON.
  readonly content?: (row: T) => string;
};

// One scalar subquery (`sql` gives one value) that changes whenever the query's rows may have.
// The guards of every live query a commit touches are read in one statement.
export type Guard = {
  readonly sql: string;
  readonly parameters: readonly (string | number | null)[];
  readonly tables: readonly string[];
};

// Counters only grow (a delete bumps too), so a count and a sum over a set move with any change.
// The documents at the other end of a document's links (targets of its links, or sources of the
// links to it); a change to the links themselves re-runs the query anyway.
const linkedVersions = (end: "source_id" | "target_id", id: string): Guard => ({
  sql: `SELECT count(*) || ':' || total(v.version) FROM links l JOIN doc_versions v ON v.id = l.${end}
        WHERE l.${end === "source_id" ? "target_id" : "source_id"} = ?`,
  parameters: [id],
  tables: ["documents"],
});

// Changes with any child of `parentId`, or of the pages `below` picks. The parent's own counter is
// apart from their sum: when a page moves from it to one below, one term leaves the sum as another
// grows, and the two can cancel out.
const parentVersions = (
  parentId: string | null,
  below: string,
  parameters: Guard["parameters"],
): Guard => ({
  sql: `SELECT coalesce((SELECT version FROM doc_parent_versions WHERE parent_id = coalesce(?, '')), 0)
          || ':' || count(*) || ':' || total(version)
        FROM doc_parent_versions WHERE parent_id IN (${below})`,
  parameters: [parentId, ...parameters],
  tables: ["documents"],
});

// A document's row, and its body when `body`.
function docGuard(id: string, body: boolean): Guard {
  return body
    ? {
        sql: "SELECT version || ':' || body FROM doc_versions WHERE id = ?",
        parameters: [id],
        tables: ["documents", "document_bodies"],
      }
    : {
        sql: "SELECT version FROM doc_versions WHERE id = ?",
        parameters: [id],
        tables: ["documents"],
      };
}

export type TreeOptions = {
  rootId?: string;
  includeDeleted?: boolean;
  // Only descend into these documents (plus the top level): what a sidebar with collapsed folders
  // shows, without reading the whole tree. Omit for the full tree.
  expanded?: readonly string[];
  // Hosted: only top-level documents in this space (a grouped sidebar shows one tree per space).
  // `teamspaceId: null` is "no teamspace" (private sections); descendants follow their parent.
  teamspaceId?: string | null;
  privateOwnerId?: string;
};

// Columns of the page's space (hosted; null locally).
const SPACE_COLUMNS = "d.teamspace_id AS teamspace_id, d.private_owner_id AS private_owner_id";

// Depth-first tree order. Each row carries the path of (sortKey, id) pairs from the top, so
// ordering by it yields parents before children and siblings in (sortKey, id) order.
// char(1) and char(2) sort below every key and id character.
export function treeSql(
  options: { expanded?: boolean; teamspace?: boolean; owner?: boolean } = {},
): string {
  return `
    WITH RECURSIVE tree(id, depth, path) AS (
      SELECT id, 0, sort_key || char(1) || id
      FROM documents
      WHERE workspace_id = ? AND parent_id IS ? AND (? OR deleted_at IS NULL)${
        options.teamspace ? " AND teamspace_id IS ?" : ""
      }${options.owner ? " AND private_owner_id = ?" : ""}
      UNION ALL
      SELECT d.id, t.depth + 1, t.path || char(2) || d.sort_key || char(1) || d.id
      FROM tree t JOIN documents d ON d.parent_id = t.id
      WHERE (? OR d.deleted_at IS NULL)${
        options.expanded ? " AND t.id IN (SELECT value FROM json_each(?))" : ""
      }
    )
    SELECT ${documentColumns("d")}, t.depth AS depth, ${SPACE_COLUMNS}
    FROM tree t CROSS JOIN documents d ON d.id = t.id
    ORDER BY t.path`;
}

export function treeParameters(workspaceId: string, options: TreeOptions = {}) {
  const all = options.includeDeleted ? 1 : 0;
  return [
    workspaceId,
    options.rootId ?? null,
    all,
    ...(options.teamspaceId !== undefined ? [options.teamspaceId] : []),
    ...(options.privateOwnerId !== undefined ? [options.privateOwnerId] : []),
    all,
    ...(options.expanded ? [JSON.stringify(options.expanded)] : []),
  ];
}

export function listTree(workspaceId: string, options: TreeOptions = {}): StoreQuery<TreeEntry> {
  return {
    name: "listTree",
    sql: treeSql({
      expanded: options.expanded !== undefined,
      teamspace: options.teamspaceId !== undefined,
      owner: options.privateOwnerId !== undefined,
    }),
    parameters: treeParameters(workspaceId, options),
    map: toTreeEntry,
    key: (e) => e.id,
    tables: ["documents"],
    // With `expanded`, every row is a child of the root or of an expanded document.
    ...(options.expanded
      ? {
          guard: parentVersions(options.rootId ?? null, "SELECT value FROM json_each(?)", [
            JSON.stringify(options.expanded),
          ]),
        }
      : {}),
  };
}

const childEntriesSelect = `
  SELECT ${documentColumns("d")}, ${SPACE_COLUMNS},
         (SELECT count(*) FROM documents c WHERE c.parent_id = d.id AND c.deleted_at IS NULL) AS child_count
  FROM documents d
  WHERE d.workspace_id = ? AND d.parent_id IS ? AND (? OR d.deleted_at IS NULL)`;

// The top-level pages of a hosted workspace that stand in one section of a person's sidebar.
export type Space =
  | { teamspaceId: string }
  // Also pages in no space yet: made on this device, and not on the server.
  | { privateOf: string }
  // In a teamspace the person is not in, or another person's private page.
  | { sharedWith: string };

// `tables`: what it reads besides `documents`.
function spaceFilter(space: Space): { sql: string; parameters: string[]; tables: string[] } {
  if ("teamspaceId" in space)
    return { sql: "d.teamspace_id = ?", parameters: [space.teamspaceId], tables: [] };
  if ("privateOf" in space)
    return {
      sql: "d.teamspace_id IS NULL AND (d.private_owner_id IS NULL OR d.private_owner_id = ?)",
      parameters: [space.privateOf],
      tables: [],
    };
  return {
    // NULL is not in an empty list, so the first test has to say it.
    sql: `(d.teamspace_id IS NULL AND d.private_owner_id <> ?) OR (d.teamspace_id IS NOT NULL
          AND d.teamspace_id NOT IN (
            SELECT m.teamspace_id FROM teamspace_members m JOIN teamspaces t ON t.id = m.teamspace_id
            WHERE m.user_id = ?))`,
    parameters: [space.sharedWith, space.sharedWith],
    tables: ["teamspace_members", "teamspaces"],
  };
}

// The first `limit` of a level: neither the rows, their child counts nor the guard read the rest.
export function firstChildren(
  workspaceId: string,
  parentId: string | null,
  options: { limit: number; space?: Space },
): StoreQuery<ChildEntry> {
  const space = options.space && spaceFilter(options.space);
  const first = `SELECT d.id FROM documents d
    WHERE d.workspace_id = ? AND d.parent_id IS ? AND d.deleted_at IS NULL${space ? ` AND (${space.sql})` : ""}
    ORDER BY d.sort_key, d.id LIMIT ?`;
  const parameters = [workspaceId, parentId, ...(space?.parameters ?? []), options.limit];
  return {
    name: "firstChildren",
    sql: `
  SELECT ${documentColumns("d")}, ${SPACE_COLUMNS},
         (SELECT count(*) FROM documents c WHERE c.parent_id = d.id AND c.deleted_at IS NULL) AS child_count
  FROM documents d WHERE d.id IN (${first})
  ORDER BY d.sort_key, d.id`,
    parameters,
    map: toChildEntry,
    key: (e) => e.id,
    tables: ["documents", ...(space?.tables ?? [])],
    guard: parentVersions(parentId, first, parameters),
  };
}

export const childEntriesSql = `${childEntriesSelect}
  ORDER BY d.sort_key, d.id`;

// One level of the tree, each child with its number of live children: enough to paint a collapsed
// sidebar. Watch one per expanded folder.
export function children(
  workspaceId: string,
  parentId: string | null,
  options: {
    includeDeleted?: boolean;
    // Hosted: only children in this space (see TreeOptions).
    teamspaceId?: string | null;
    privateOwnerId?: string;
  } = {},
): StoreQuery<ChildEntry> {
  const teamspace = options.teamspaceId !== undefined;
  const owner = options.privateOwnerId !== undefined;
  return {
    name: "children",
    sql: `${childEntriesSelect}${teamspace ? " AND d.teamspace_id IS ?" : ""}${
      owner ? " AND d.private_owner_id = ?" : ""
    }
  ORDER BY d.sort_key, d.id`,
    parameters: [
      workspaceId,
      parentId,
      options.includeDeleted ? 1 : 0,
      ...(teamspace ? [options.teamspaceId!] : []),
      ...(owner ? [options.privateOwnerId!] : []),
    ],
    map: toChildEntry,
    key: (e) => e.id,
    tables: ["documents"],
    // The children, and theirs (childCount).
    guard: parentVersions(parentId, "SELECT id FROM documents WHERE parent_id IS ?", [parentId]),
  };
}

export function getDoc(
  id: string,
  options: { includeBody?: boolean } = {},
): StoreQuery<DocWithBody> {
  const withBody = options.includeBody ?? true;
  return {
    name: "getDoc",
    sql: withBody
      ? `SELECT ${documentColumns("d")}, b.markdown AS body_markdown, b.version AS body_version
         FROM documents d LEFT JOIN document_bodies b ON b.id = d.id WHERE d.id = ?`
      : `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE id = ?`,
    parameters: [id],
    map: toDocWithBody,
    key: (r) => r.document.id,
    tables: withBody ? ["documents", "document_bodies"] : ["documents"],
    guard: docGuard(id, withBody),
    // The body by its version (a hash of the Markdown), not by serialising the whole text.
    content: (r) => `${JSON.stringify(r.document)}\u0000${r.body?.version ?? ""}`,
  };
}

// These documents, in no order, trashed ones included. One query however many are asked for.
export function documentsById(ids: readonly string[]): StoreQuery<Document> {
  const list = JSON.stringify(ids);
  return {
    name: "documentsById",
    sql: `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE id IN (SELECT value FROM json_each(?))`,
    parameters: [list],
    map: toDocument,
    key: (d) => d.id,
    tables: ["documents"],
    guard: {
      sql: `SELECT count(*) || ':' || total(version) FROM doc_versions
            WHERE id IN (SELECT value FROM json_each(?))`,
      parameters: [list],
      tables: ["documents"],
    },
  };
}

// The depth bound ends the walk on a parent cycle in bad data.
const ANCESTORS = `WITH RECURSIVE up(id, parent_id, title, depth) AS (
    SELECT id, parent_id, title, 0 FROM documents WHERE id = ?
    UNION ALL
    SELECT d.id, d.parent_id, d.title, up.depth + 1
    FROM up JOIN documents d ON d.id = up.parent_id WHERE up.depth < 64
  )`;

// The pages above a document, from the top down to its parent, trashed ones included. Stops below
// the first one this device does not have (a page shared without its parents).
export function ancestors(id: string): StoreQuery<Pick<Document, "id" | "title">> {
  return {
    name: "ancestors",
    sql: `${ANCESTORS}
          SELECT id, title FROM up GROUP BY id HAVING min(depth) > 0 ORDER BY min(depth) DESC`,
    parameters: [id],
    map: (row) => ({ id: String(row.id), title: String(row.title ?? "") }),
    key: (d) => d.id,
    tables: ["documents"],
    // What the rows hold, not a sum of versions: a move swaps the set, and the sums could match.
    guard: {
      sql: `${ANCESTORS} SELECT json_group_array(json_array(id, title)) FROM up`,
      parameters: [id],
      tables: ["documents"],
    },
  };
}

// One page on the way up from page `of`: itself (`up` 0), its parent (1), and so on.
export type PathEntry = {
  of: string;
  up: number;
  id: string;
  title: string;
  properties: Document["properties"];
  deletedAt: string | null;
  collection: boolean;
  teamspaceId: string | null;
  privateOwnerId: string | null;
};

// Where pages are, for breadcrumbs. A path ends early at a page this person cannot see.
export function paths(ids: readonly string[]): StoreQuery<PathEntry> {
  return {
    name: "paths",
    sql: `WITH RECURSIVE path(of, id, up) AS (
            SELECT value, value, 0 FROM json_each(?)
            UNION ALL
            SELECT p.of, d.parent_id, p.up + 1 FROM path p JOIN documents d ON d.id = p.id
            WHERE d.parent_id IS NOT NULL AND p.up < 100
          )
          SELECT p.of AS "of", p.up AS up, ${documentColumns("d")}, ${SPACE_COLUMNS},
                 EXISTS (SELECT 1 FROM databases x WHERE x.id = d.id AND x.deleted_at IS NULL) AS collection
          FROM path p JOIN documents d ON d.id = p.id
          ORDER BY p.of, p.up`,
    parameters: [JSON.stringify(ids)],
    map: (row) => {
      const { id, title, properties, deletedAt } = toDocument(row);
      return {
        of: String(row.of),
        up: Number(row.up),
        id,
        title,
        properties,
        deletedAt,
        collection: Boolean(row.collection),
        teamspaceId: (row.teamspace_id as string | null) ?? null,
        privateOwnerId: (row.private_owner_id as string | null) ?? null,
      };
    },
    key: (entry) => `${entry.of}:${entry.up}`,
    tables: ["documents", "databases"],
  };
}

// Live documents, most recently changed first (title, properties, place or body). Hosted: a
// collaborative edit does not touch `updated_at` until something else on the row changes.
// Read from doc_props: its index gives this order without a sort (the id ends every entry of a
// WITHOUT ROWID index), and documents needs no other index for it.
export function recent(
  workspaceId: string,
  options: { limit?: number } = {},
): StoreQuery<Document> {
  return {
    name: "recent",
    sql: `SELECT id, workspace_id, parent_id, title, sort_key, json(props) AS properties, created_at,
                 updated_at, deleted_at, created_by, updated_by
          FROM doc_props
          WHERE workspace_id = ? AND deleted_at IS NULL
          ORDER BY updated_at DESC, id DESC
          LIMIT ?`,
    parameters: [workspaceId, options.limit ?? 20],
    map: toDocument,
    key: (d) => d.id,
    tables: ["documents"],
  };
}

// Live pages whose `key` is `value` or a list holding it, leaving out rows of a collection with a
// property of that key (their option belongs to the schema): what doc.deletePropertyValue changes.
// Read from doc_props: its JSONB is about twice as fast to search as the documents view's text.
export function pagesWithValue(
  workspaceId: string,
  key: string,
  value: string,
): StoreQuery<Document> {
  return {
    name: "pagesWithValue",
    sql: `SELECT d.id, d.workspace_id, d.parent_id, d.title, d.sort_key, json(d.props) AS properties,
                 d.created_at, d.updated_at, d.deleted_at, d.created_by, d.updated_by
          FROM doc_props d
          WHERE d.workspace_id = ? AND d.deleted_at IS NULL
            AND EXISTS (
              SELECT 1 FROM json_each(d.props) p WHERE p.key = ? AND (
                (p.type = 'text' AND p.value = ?)
                OR (p.type = 'array' AND EXISTS (
                  SELECT 1 FROM json_each(p.value) v WHERE v.type = 'text' AND v.value = ?))))
            AND NOT EXISTS (
              SELECT 1 FROM databases db JOIN database_properties dp ON dp.database_id = db.id
              WHERE db.id = d.parent_id AND db.deleted_at IS NULL
                AND dp.key = ? AND dp.deleted_at IS NULL)
          ORDER BY d.id`,
    parameters: [workspaceId, key, value, value, key],
    map: toDocument,
    key: (d) => d.id,
    tables: ["documents", "databases", "database_properties"],
  };
}

const BACKLINK_COLUMNS = `s.id AS source_id, s.title AS source_title, s.parent_id AS source_parent_id,
  s.workspace_id AS workspace_id, l.kind AS kind, l.syntax AS syntax, l.target_ref AS target_ref,
  l.source_block_id AS source_block_id, l.target_heading AS target_heading,
  l.target_block_id AS target_block_id, l.source_property AS source_property, l.id AS link_id`;

const backlinkKey = (b: Backlink) =>
  [
    b.source.id,
    b.kind,
    b.syntax,
    b.targetRef,
    b.targetHeading,
    b.targetBlockId,
    b.sourceBlockId,
    b.sourceProperty ?? "",
  ].join("\u0000");

// `limit` and `offset` count the pages that link here, not their links. By title.
export function backlinks(
  id: string,
  { limit = -1, offset = 0 }: { limit?: number; offset?: number } = {},
): StoreQuery<Backlink> {
  return {
    name: "backlinks",
    // The links themselves are read of these pages only.
    sql: `SELECT ${BACKLINK_COLUMNS}
          FROM (
            SELECT p.id, p.title, p.parent_id, p.workspace_id
            FROM (SELECT DISTINCT source_id FROM links WHERE target_id = ?) x
            CROSS JOIN doc_props p ON p.id = x.source_id
            WHERE p.deleted_at IS NULL ORDER BY p.title, p.id LIMIT ? OFFSET ?
          ) s CROSS JOIN links l ON l.target_id = ? AND l.source_id = s.id
          ORDER BY s.title, s.id, l.id`,
    parameters: [id, limit, offset, id],
    map: toBacklink,
    key: backlinkKey,
    tables: ["links", "documents"],
    guard: linkedVersions("source_id", id),
  };
}

export function blockBacklinks(id: string, blockId: string): StoreQuery<Backlink> {
  return {
    name: "blockBacklinks",
    sql: `SELECT ${BACKLINK_COLUMNS}
          FROM links l JOIN documents s ON s.id = l.source_id
          WHERE l.target_id = ? AND l.target_block_id = ? AND s.deleted_at IS NULL
          ORDER BY s.title, s.id, l.id`,
    parameters: [id, blockId],
    map: toBacklink,
    key: backlinkKey,
    tables: ["links", "documents"],
    guard: linkedVersions("source_id", id),
  };
}

// The links in one document as written, each with the live document it resolves to (null when
// it resolves to nothing or to the trash) and that document's page icon (`target.icon`, the `icon`
// property as written, or null), so an editor draws them without a query per target. Body links
// first, then property links; ids are minted in document order.
export function outgoingLinks(sourceId: string): StoreQuery<OutgoingLink> {
  return {
    name: "outgoingLinks",
    sql: `SELECT l.id AS link_id, l.kind AS kind, l.syntax AS syntax, l.target_ref AS target_ref,
                 l.target_heading AS target_heading, l.target_block_id AS target_block_id,
                 l.source_block_id AS source_block_id, l.source_property AS source_property,
                 t.id AS target_id, t.title AS target_title, t.parent_id AS target_parent_id,
                 t.workspace_id AS target_workspace_id,
                 json_extract(t.properties, '$.icon') AS target_icon
          FROM links l
          LEFT JOIN documents t ON t.id = l.target_id AND t.deleted_at IS NULL
          WHERE l.source_id = ?
          ORDER BY l.source_property IS NOT NULL, l.id`,
    parameters: [sourceId],
    map: withTargetIcon,
    key: (l) => l.id,
    tables: ["links", "documents"],
    guard: linkedVersions("target_id", sourceId),
  };
}

function withTargetIcon(row: Record<string, unknown>): OutgoingLink {
  const link = toOutgoingLink(row);
  if (!link.target) return link;
  const icon = typeof row.target_icon === "string" ? row.target_icon : null;
  return { ...link, target: { ...link.target, icon } };
}

// Links in live documents whose target does not exist or is in the trash. Three disjoint sets,
// each read through an index rather than every link: unresolved (the `target` index; `+` keeps
// SQLite off the workspace index), to a trashed document (doc_props_trashed), and to an id no
// document has (the distinct targets, from the same index).
export function unresolvedLinks(workspaceId: string): StoreQuery<UnresolvedLink> {
  return {
    name: "unresolvedLinks",
    sql: `SELECT s.id AS source_id, s.title AS source_title, s.parent_id AS source_parent_id,
                 s.workspace_id AS workspace_id, l.kind AS kind, l.syntax AS syntax,
                 l.target_ref AS target_ref
          FROM (
            SELECT id FROM links WHERE target_id IS NULL AND +workspace_id = ?
            UNION ALL
            SELECT l.id FROM doc_props t CROSS JOIN links l ON l.target_id = t.id
            WHERE t.workspace_id = ? AND t.deleted_at IS NOT NULL
            UNION ALL
            SELECT l.id FROM (SELECT DISTINCT target_id AS id FROM links WHERE target_id IS NOT NULL) g
            CROSS JOIN links l ON l.target_id = g.id
            WHERE NOT EXISTS (SELECT 1 FROM doc_keys k WHERE k.doc_id = g.id)
          ) u
          CROSS JOIN links l ON l.id = u.id
          JOIN documents s ON s.id = l.source_id
          WHERE l.workspace_id = ? AND s.deleted_at IS NULL
          ORDER BY l.target_ref, s.title, s.id`,
    parameters: [workspaceId, workspaceId, workspaceId],
    tables: ["documents", "links"],
    map: toUnresolvedLink,
    key: (l) => `${l.source.id}\u0000${l.kind}\u0000${l.syntax}\u0000${l.targetRef}`,
  };
}

// Turns free text into an FTS5 query: every word must match, as a prefix. Quoting each word keeps
// user input from being read as FTS syntax.
export function toFtsQuery(text: string): string | null {
  const words = text.match(/[\p{L}\p{N}]+/gu);
  if (!words) return null;
  return words.map((w) => `"${w}"*`).join(" ");
}

// Body text containing any of the phrases, as whole words in order.
export function toMentionQuery(phrases: readonly string[]): string | null {
  const quoted = phrases
    .map((p) => p.match(/[\p{L}\p{N}]+/gu))
    .filter((words): words is RegExpMatchArray => words !== null)
    .map((words) => `"${words.join(" ")}"`);
  return quoted.length > 0 ? `body : (${quoted.join(" OR ")})` : null;
}

export function unlinkedMentions(
  workspaceId: string,
  targetId: string,
  phrases: readonly string[],
  options: { limit?: number } = {},
): StoreQuery<UnlinkedMention> {
  const match = toMentionQuery(phrases);
  return {
    name: "unlinkedMentions",
    sql: match
      ? `SELECT d.id AS source_id, d.title AS source_title, d.parent_id AS source_parent_id,
                d.workspace_id AS workspace_id,
                snippet(search_fts, 1, '<mark>', '</mark>', '…', 12) AS snippet
         FROM search_fts
         JOIN search_map m ON m.rowid = search_fts.rowid
         JOIN documents d ON d.id = m.doc_id
         WHERE search_fts MATCH ? AND d.workspace_id = ? AND d.deleted_at IS NULL AND d.id != ?
           AND d.id NOT IN (SELECT source_id FROM links WHERE target_id = ?)
         ORDER BY d.title, d.id
         LIMIT ?`
      : "SELECT NULL AS source_id WHERE 0",
    parameters: match ? [match, workspaceId, targetId, targetId, options.limit ?? 50] : [],
    map: toMention,
    key: (m) => m.source.id,
    tables: ["documents", "document_bodies", "links"],
  };
}

// Of the pages with a short word in their title, the ones made last that are looked at.
const SHORT_TITLES = 1000;

// A word of one or two letters is in most pages, and how often says nothing: titles come first, the one
// that is the word before the others, then the page changed last; and only where those are too few,
// the pages made last that have it in their text. None is ranked, and no similar title is looked for.
function shortSearch(
  workspaceId: string,
  text: string,
  match: string,
  limit: number,
): StoreQuery<SearchHit> {
  const inWorkspace = `CROSS JOIN search_map m ON m.rowid = search_fts.rowid
           CROSS JOIN doc_props d ON d.id = m.doc_id
           WHERE search_fts MATCH ? AND d.workspace_id = ? AND d.deleted_at IS NULL`;
  return {
    name: "search",
    sql: `WITH exact AS MATERIALIZED (
            SELECT d.id, d.title, d.updated_at FROM doc_keys k JOIN doc_props d ON d.id = k.doc_id
            WHERE k.workspace_id = ? AND k.key = ? AND d.deleted_at IS NULL LIMIT ?),
          titles AS MATERIALIZED (
            SELECT id, title, row_number() OVER (ORDER BY exact DESC, updated_at DESC, id DESC) AS n
            FROM (
              SELECT id, title, updated_at, 1 AS exact FROM exact
              UNION ALL
              SELECT * FROM (
                SELECT d.id, d.title, d.updated_at, 0 FROM search_fts ${inWorkspace}
                ORDER BY search_fts.rowid DESC LIMIT ${SHORT_TITLES})
              WHERE id NOT IN (SELECT id FROM exact))
            ORDER BY n LIMIT ?),
          texts AS MATERIALIZED (
            SELECT d.id, d.title, snippet(search_fts, -1, '<mark>', '</mark>', '…', 16) AS snippet,
                   search_fts.rowid AS made
            FROM search_fts ${inWorkspace} AND d.id NOT IN (SELECT id FROM titles)
            ORDER BY search_fts.rowid DESC LIMIT ? - (SELECT count(*) FROM titles))
          SELECT id, title, title AS snippet, (n - 1) / 1e6 - 2 AS score FROM titles
          UNION ALL
          SELECT id, title, snippet, (row_number() OVER (ORDER BY made DESC) - 1) / 1e6 - 1 FROM texts
          ORDER BY score`,
    parameters: [
      workspaceId,
      asciiLower(text.trim()),
      limit,
      `title : (${match})`,
      workspaceId,
      limit,
      match,
      workspaceId,
      limit,
    ],
    map: toSearchHit,
    key: (h) => h.id,
    tables: ["documents", "document_bodies"],
  };
}

export function search(
  workspaceId: string,
  text: string,
  options: { limit?: number } = {},
): StoreQuery<SearchHit> {
  const match = toFtsQuery(text);
  const limit = options.limit ?? 20;
  if (match && isShortSearch(text) && !splitUniqueId(text))
    return shortSearch(workspaceId, text, match, limit);
  // A title equal to the query comes first. Looked up in doc_keys (lower(trim(title))): reading
  // each match's title in the score doubled the time of a common word.
  const fts = `SELECT d.id AS id, d.title AS title,
                snippet(search_fts, -1, '<mark>', '</mark>', '…', 16) AS snippet,
                bm25(search_fts, 10.0, 1.0) - CASE WHEN d.id IN (
                  SELECT doc_id FROM doc_keys WHERE workspace_id = ? AND key = ?
                ) THEN 1e6 ELSE 0 END AS score
         FROM search_fts
         JOIN search_map m ON m.rowid = search_fts.rowid
         JOIN doc_props d ON d.id = m.doc_id
         WHERE search_fts MATCH ? AND d.workspace_id = ? AND d.deleted_at IS NULL`;
  const ftsParameters = [workspaceId, asciiLower(text.trim()), match, workspaceId];
  const id = splitUniqueId(text);
  // "LYD-12" also finds the row numbered 12 by a uniqueId property with prefix LYD, first.
  const hits = id
    ? `SELECT id, title, snippet, min(score) AS score FROM (
         SELECT d.id AS id, d.title AS title,
                '<mark>' || json_extract(p.config, '$.prefix') || '-' || ? || '</mark>' AS snippet,
                ${UNIQUE_ID_SCORE} AS score
         FROM database_properties p
         JOIN databases b ON b.id = p.database_id AND b.deleted_at IS NULL
         JOIN doc_props d ON d.parent_id = p.database_id
         WHERE p.type = 'uniqueId' AND p.deleted_at IS NULL AND p.workspace_id = ?
           AND lower(json_extract(p.config, '$.prefix')) = ? AND d.deleted_at IS NULL
           AND (d.props ->> ('$.' || json_quote(p.key))) = ?
         UNION ALL ${fts})
       GROUP BY id`
    : fts;
  const hitParameters = id
    ? [String(id.n), workspaceId, id.prefix.toLowerCase(), id.n, ...ftsParameters]
    : ftsParameters;
  // When nothing matches, titles sharing enough trigrams with the query (doc_props.gram_text),
  // scored after any real match would be: as `@lydie/runtime`'s memory search and the hosted
  // core. The hits run twice (NOT EXISTS stops at the first one): a CTE used twice was 4× slower.
  // The check is the outer loop of a CROSS JOIN, so with hits doc_props is not read at all;
  // without, it is scanned (`+`: through the workspace index it is one lookup per row).
  const grams = queryTrigrams(text);
  const found = grams.map(() => "(instr(d.gram_text, ?) > 0)").join(" + ");
  return {
    name: "search",
    // A query that can never match keeps the descriptor watchable for empty input.
    sql: !match
      ? "SELECT NULL AS id WHERE 0"
      : `SELECT id, title, snippet, score FROM (
           SELECT * FROM (
             SELECT id, title, snippet, score, 0 AS len FROM (${hits}) ORDER BY score, id LIMIT ?)
           UNION ALL
           SELECT id, title, title, 1.0 - found * 1.0 / ?, length(title) FROM (
             SELECT d.id, d.title, ${found} AS found
             FROM (SELECT 1 WHERE NOT EXISTS (${hits})) CROSS JOIN doc_props d
             WHERE +d.workspace_id = ? AND d.deleted_at IS NULL)
           WHERE found * 1.0 / ? >= ?)
         ORDER BY score, len, id
         LIMIT ?`,
    parameters: !match
      ? []
      : [
          ...hitParameters,
          limit,
          grams.length,
          ...grams,
          ...hitParameters,
          workspaceId,
          grams.length,
          SIMILAR_TITLE,
          limit,
        ],
    map: toSearchHit,
    key: (h) => h.id,
    tables: ["documents", "document_bodies", ...(id ? ["databases", "database_properties"] : [])],
  };
}

export function attachments(
  workspaceId: string,
  options: { documentId?: string; includeDeleted?: boolean } = {},
): StoreQuery<Attachment> {
  return {
    name: "attachments",
    sql: `SELECT ${ATTACHMENT_COLUMNS} FROM attachments
          WHERE workspace_id = ? AND (? IS NULL OR document_id = ?) AND (? OR deleted_at IS NULL)
          ORDER BY created_at DESC, id DESC`,
    parameters: [
      workspaceId,
      options.documentId ?? null,
      options.documentId ?? null,
      options.includeDeleted ? 1 : 0,
    ],
    map: toAttachment,
    key: (a) => a.id,
    tables: ["attachments"],
  };
}

// A document's threads and replies (resolved ones included, deleted ones not), oldest first.
export function threads(documentId: string): StoreQuery<ThreadRow> {
  return {
    name: "threads",
    sql: `SELECT ${THREAD_COLUMNS} FROM threads
          WHERE document_id = ? AND deleted_at IS NULL
          ORDER BY created_at, id`,
    parameters: [documentId],
    map: toThreadRow,
    key: (t) => t.id,
    tables: ["threads"],
  };
}

// The person's favorites in a workspace, in the order added (trashed documents included).
export function favorites(workspaceId: string): StoreQuery<Favorite> {
  return {
    name: "favorites",
    sql: `SELECT ${FAVORITE_COLUMNS} FROM favorites WHERE workspace_id = ? ORDER BY id`,
    parameters: [workspaceId],
    map: toFavorite,
    key: (f) => f.id,
    tables: ["favorites"],
  };
}

// ---- Databases (schema and views; rows come from Store.liveView / queryView)

export type DatabaseSummary = Database &
  Required<PageStanding> & { title: string; parentId: string | null };

const prefixed = (alias: string, columns: string) =>
  columns
    .split(", ")
    .map((c) => `${alias}.${c}`)
    .join(", ");

// Live databases of a workspace (database documents not in the trash), by title.
export function databases(workspaceId: string): StoreQuery<DatabaseSummary> {
  return {
    name: "databases",
    sql: `SELECT ${prefixed("x", DATABASE_COLUMNS)}, d.title AS title, d.parent_id AS parent_id,
                 ${SPACE_COLUMNS}
          FROM databases x JOIN documents d ON d.id = x.id
          WHERE x.workspace_id = ? AND x.deleted_at IS NULL AND d.deleted_at IS NULL
          ORDER BY d.title, x.id`,
    parameters: [workspaceId],
    map: (row) => ({
      ...toDatabase(row),
      title: String(row.title),
      parentId: (row.parent_id as string | null) ?? null,
      ...spaceOf(row),
    }),
    key: (d) => d.id,
    tables: ["databases", "documents"],
    // The databases' own documents (their rows change `databases`, which re-runs it anyway).
    guard: {
      sql: `SELECT count(*) || ':' || total(v.version) FROM databases x JOIN doc_versions v ON v.id = x.id
            WHERE x.workspace_id = ?`,
      parameters: [workspaceId],
      tables: ["documents"],
    },
  };
}

// Zero or one row: the database's settings (also while it is deleted).
export function database(id: string): StoreQuery<Database> {
  return {
    name: "database",
    sql: `SELECT ${DATABASE_COLUMNS} FROM databases WHERE id = ?`,
    parameters: [id],
    map: toDatabase,
    key: (d) => d.id,
    tables: ["databases"],
  };
}

export function databaseProperties(
  databaseId: string,
  options: { includeDeleted?: boolean } = {},
): StoreQuery<DatabaseProperty> {
  return {
    name: "databaseProperties",
    sql: `SELECT ${PROPERTY_COLUMNS} FROM database_properties
          WHERE database_id = ? AND (? OR deleted_at IS NULL) ORDER BY sort_key, id`,
    parameters: [databaseId, options.includeDeleted ? 1 : 0],
    map: toProperty,
    key: (p) => p.id,
    tables: ["database_properties"],
  };
}

export function databaseViews(
  databaseId: string,
  options: { includeDeleted?: boolean } = {},
): StoreQuery<DatabaseView> {
  return {
    name: "databaseViews",
    sql: `SELECT ${VIEW_COLUMNS} FROM database_views
          WHERE database_id = ? AND (? OR deleted_at IS NULL) ORDER BY sort_key, id`,
    parameters: [databaseId, options.includeDeleted ? 1 : 0],
    map: toView,
    key: (v) => v.id,
    tables: ["database_views"],
  };
}

// Zero or one row: every workspace has one (`Store.workspaces.put` locally, sync when hosted).
export function workspace(workspaceId: string): StoreQuery<WorkspaceRow> {
  return {
    name: "workspace",
    sql: `SELECT id, name, image, slug FROM workspaces WHERE id = ?`,
    parameters: [workspaceId],
    map: toWorkspace,
    key: (w) => w.id,
    tables: ["workspaces"],
  };
}

// ---- Team and access (hosted; empty in local mode)

export function workspaceMembers(workspaceId: string): StoreQuery<WorkspaceMemberRow> {
  return {
    name: "workspaceMembers",
    sql: `SELECT id, workspace_id, user_id, role, user_name, user_email, user_image, created_at, updated_at
          FROM workspace_members WHERE workspace_id = ? ORDER BY user_name, user_id`,
    parameters: [workspaceId],
    map: toWorkspaceMember,
    key: (m) => m.id,
    tables: ["workspace_members"],
  };
}

export function teamspaces(workspaceId: string): StoreQuery<TeamspaceRow> {
  return {
    name: "teamspaces",
    sql: `SELECT id, workspace_id, name, description, icon, visibility, is_default, created_by, created_at, updated_at
          FROM teamspaces WHERE workspace_id = ? ORDER BY name, id`,
    parameters: [workspaceId],
    map: toTeamspace,
    key: (t) => t.id,
    tables: ["teamspaces"],
  };
}

export function teamspaceMembers(teamspaceId: string): StoreQuery<TeamspaceMemberRow> {
  return {
    name: "teamspaceMembers",
    sql: `SELECT id, workspace_id, teamspace_id, user_id, role, created_at
          FROM teamspace_members WHERE teamspace_id = ? ORDER BY role DESC, user_id`,
    parameters: [teamspaceId],
    map: toTeamspaceMember,
    key: (m) => m.id,
    tables: ["teamspace_members"],
  };
}

export function teamspaceMemberships(
  workspaceId: string,
  userId: string,
): StoreQuery<TeamspaceMemberRow> {
  return {
    name: "teamspaceMemberships",
    sql: `SELECT id, workspace_id, teamspace_id, user_id, role, created_at
          FROM teamspace_members WHERE workspace_id = ? AND user_id = ? ORDER BY teamspace_id`,
    parameters: [workspaceId, userId],
    map: toTeamspaceMember,
    key: (m) => m.id,
    tables: ["teamspace_members"],
  };
}

// A database's row templates (config.templateIds), in that order, live ones only (LYD-209).
export function databaseTemplates(databaseId: string): StoreQuery<Document> {
  return {
    name: "databaseTemplates",
    sql: `SELECT ${documentColumns("d")}
          FROM databases db, json_each(db.config, '$.templateIds') t
          JOIN documents d ON d.id = t.value
          WHERE db.id = ? AND d.deleted_at IS NULL
          ORDER BY t.key`,
    parameters: [databaseId],
    map: toDocument,
    key: (d) => d.id,
    tables: ["databases", "documents"],
  };
}

// The grants on one document (not inherited ones; the core's share.get resolves those).
export function grants(documentId: string): StoreQuery<DocumentGrantRow> {
  return {
    name: "grants",
    sql: `SELECT id, workspace_id, document_id, principal_type, principal_id, level, scope_id, created_by, created_at, updated_at
          FROM document_grants WHERE document_id = ? ORDER BY created_at, id`,
    parameters: [documentId],
    map: toGrant,
    key: (g) => g.id,
    tables: ["document_grants"],
  };
}

// The level in a subquery: joined, SQLite reads every scope for each document.
const ACCESS_COLUMNS = `d.id AS id, d.teamspace_id AS teamspace_id, d.private_owner_id AS private_owner_id,
  d.restricted AS restricted, d.scope_id AS scope_id,
  (SELECT a.level FROM access_scope_members a WHERE a.scope_id = d.scope_id LIMIT 1) AS level`;

// Zero or one row: the document's space and the signed-in user's level in it (through its scope).
export function myAccess(documentId: string): StoreQuery<DocumentAccess> {
  return {
    name: "myAccess",
    sql: `SELECT ${ACCESS_COLUMNS} FROM documents d WHERE d.id = ?`,
    parameters: [documentId],
    map: toDocumentAccess,
    key: (a) => a.documentId,
    tables: ["documents", "access_scope_members"],
    guard: docGuard(documentId, false),
  };
}

// myAccess for several documents at once, in no order; none for one that is not here.
export function accessOf(ids: readonly string[]): StoreQuery<DocumentAccess> {
  return {
    name: "accessOf",
    sql: `SELECT ${ACCESS_COLUMNS} FROM json_each(?) j CROSS JOIN documents d ON d.id = j.value`,
    parameters: [JSON.stringify(ids)],
    map: toDocumentAccess,
    key: (a) => a.documentId,
    tables: ["documents", "access_scope_members"],
  };
}

// Every page of a cloud workspace on this device, trashed ones too, with what a copy of it in a folder
// goes by: the person's level, the version of its body, and whether someone was given this page apart
// from those who have what it is in.
export function pageCopies(workspaceId: string): StoreQuery<PageCopy> {
  return {
    name: "pageCopies",
    sql: `SELECT ${documentColumns("d")}, d.teamspace_id, d.private_owner_id, d.restricted, d.scope_id,
            (SELECT a.level FROM access_scope_members a WHERE a.scope_id = d.scope_id LIMIT 1) AS level,
            (SELECT b.version FROM body_versions b WHERE b.id = d.id) AS body_version,
            EXISTS (SELECT 1 FROM document_grants g WHERE g.document_id = d.id) AS has_grants
          FROM documents d WHERE d.workspace_id = ? ORDER BY d.id`,
    parameters: [workspaceId],
    map: toPageCopy,
    key: (p) => p.document.id,
    tables: ["documents", "access_scope_members", "body_versions", "document_grants"],
  };
}

// What is on its way to the server (`Store.oplog`), without what it says.
export type PendingOperation = { id: string; operation: string; documentId: string | null };

export function pendingOperations(): StoreQuery<PendingOperation> {
  return {
    name: "pendingOperations",
    sql: "SELECT id, operation, input ->> '$.id' AS document_id FROM operation_log ORDER BY id",
    parameters: [],
    map: (r) => ({
      id: String(r.id),
      operation: String(r.operation),
      documentId: (r.document_id as string | null) ?? null,
    }),
    key: (r) => r.id,
    tables: ["operation_log"],
  };
}

export function bodies(workspaceId: string): StoreQuery<{ id: string } & DocumentBody> {
  return {
    name: "bodies",
    sql: "SELECT id, markdown, version FROM document_bodies WHERE workspace_id = ?",
    parameters: [workspaceId],
    map: (r) => ({
      id: String(r.id),
      markdown: String(r.markdown ?? ""),
      version: String(r.version),
    }),
    key: (r) => r.id,
    tables: ["document_bodies"],
  };
}

// A public link counts until it is revoked (the row leaves) or expires. Timestamps arrive as
// Postgres text ("2026-11-16 10:00:00Z"), which julianday reads as well as ISO.
const LIVE_LINK = "(s.expires_at IS NULL OR julianday(s.expires_at) > julianday('now'))";

// Live pages with a live public link of their own. Expiry is checked when the query runs: a link
// that lapses later shows until the next change to the tables.
export function publicPages(workspaceId: string): StoreQuery<PublicPageRow> {
  return {
    name: "publicPages",
    sql: `SELECT s.document_id AS id, MAX(s.include_subpages) AS include_subpages
          FROM share_links s JOIN documents d ON d.id = s.document_id
          WHERE s.workspace_id = ? AND d.deleted_at IS NULL AND ${LIVE_LINK}
          GROUP BY s.document_id ORDER BY s.document_id`,
    parameters: [workspaceId],
    map: toPublicPage,
    key: (p) => p.documentId,
    tables: ["share_links", "documents"],
  };
}

// Zero or one row: the nearest page whose public link reaches this one, as the core's public read
// resolves it: the page's own links, or a link with subpages on a page above, through live pages
// and up to (and including) the first restricted one.
export function publicAccess(documentId: string): StoreQuery<PublicAccess> {
  return {
    name: "publicAccess",
    sql: `WITH RECURSIVE up(id, parent_id, restricted, title, depth) AS (
            SELECT id, parent_id, restricted, title, 0 FROM documents
            WHERE id = ? AND deleted_at IS NULL
            UNION ALL
            SELECT d.id, d.parent_id, d.restricted, d.title, up.depth + 1
            FROM up JOIN documents d ON d.id = up.parent_id
            WHERE COALESCE(up.restricted, 0) = 0 AND d.deleted_at IS NULL AND up.depth < 1000
          )
          SELECT ? AS id, up.id AS source_id, up.title AS source_title, COUNT(*) AS links
          FROM up JOIN share_links s ON s.document_id = up.id
          WHERE (up.depth = 0 OR s.include_subpages = 1) AND ${LIVE_LINK}
          GROUP BY up.id, up.title, up.depth ORDER BY up.depth LIMIT 1`,
    parameters: [documentId, documentId],
    map: toPublicAccess,
    key: (a) => a.documentId,
    tables: ["documents", "share_links"],
  };
}

export const queries = {
  listTree,
  children,
  firstChildren,
  documentsById,
  paths,
  getDoc,
  ancestors,
  recent,
  pagesWithValue,
  backlinks,
  blockBacklinks,
  outgoingLinks,
  unresolvedLinks,
  unlinkedMentions,
  search,
  attachments,
  threads,
  favorites,
  databases,
  database,
  databaseProperties,
  databaseViews,
  workspace,
  workspaceMembers,
  teamspaces,
  teamspaceMembers,
  teamspaceMemberships,
  grants,
  myAccess,
  accessOf,
  pageCopies,
  pendingOperations,
  bodies,
  publicPages,
  publicAccess,
  databaseTemplates,
};
