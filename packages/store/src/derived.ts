import { TRIGRAM_SEPARATORS } from "@lydie/runtime";
import type { CommonPowerSyncDatabase, LockContext } from "@powersync/common";

// Derived tables live outside the PowerSync schema: plain SQLite objects maintained by triggers on
// PowerSync's internal tables (the pattern from PowerSync's full-text search guide). They are pure
// functions of the documents and bodies, so they can always be dropped and rebuilt.
//
// search_map gives each document a stable FTS rowid. PowerSync may rewrite rows of its internal
// tables (with new rowids) while syncing, so the FTS table must not reuse those rowids.
// The index has a page's words. Whoever saves a body lays them in search_words first, and the trigger takes
// them from there. A body saved without them is indexed as Markdown and marked (search_map.plain = 0), as is
// every page indexed before version 8: plain-text.ts gives those their words later.
// doc_keys holds each document's lower-cased title, indexed, for link resolution.
// doc_props mirrors every document's columns with its properties as JSONB, indexed by parent: the
// table database views query (2–3× faster than parsing the JSON text through PowerSync's views).
// Its gram_text is the title prepared for search's typo fallback (see gramText).
// doc_versions and doc_parent_versions count changes per document (row and body) and per parent,
// so a live query can tell that a write elsewhere left its rows alone (StoreQuery.guard).

// Bump when the derived objects change shape; the next open rebuilds them (inside the migration
// transaction, see migrations.ts).
const DERIVED_VERSION = 8;

// The title as @lydie/runtime's `trigrams` sees it, as one string: ASCII lower-case (lower()),
// separators as spaces, and every word padded "  word " with a "|" between words. A query trigram
// (never "|", never only spaces) occurs in it exactly when it is one of the title's trigrams, so
// the fallback counts them with instr() and no table of trigrams has to be written per title.
function gramText(title: string): string {
  let normal = `lower(coalesce(${title}, ''))`;
  for (const separator of TRIGRAM_SEPARATORS) {
    normal = `replace(${normal}, char(${separator.codePointAt(0)}), ' ')`;
  }
  return `'  ' || replace(${normal}, ' ', ' |  ') || ' '`;
}

export const DERIVED_TABLES = [
  "search_fts",
  "search_map",
  "search_words",
  "doc_keys",
  "doc_props",
  "doc_parent_versions",
  "doc_versions",
] as const;

export type InternalNames = { documents: string; bodies: string };

export function internalNames(db: CommonPowerSyncDatabase): InternalNames {
  const find = (name: string) => {
    const table = db.schema.tables.find((t) => t.name === name);
    if (!table) throw new Error(`The database schema has no "${name}" table; use createSchema()`);
    return table.internalName;
  };
  return { documents: find("documents"), bodies: find("document_bodies") };
}

// SQLite's lower() folds ASCII only; the store matches non-ASCII keys in JS (see ports.ts).
const titleKey = (data: string) => `lower(trim(coalesce(json_extract(${data}, '$.title'), '')))`;

function triggerStatements({ documents, bodies }: InternalNames): string[] {
  const rowid = (idExpr: string) => `(SELECT rowid FROM search_map WHERE doc_id = ${idExpr})`;
  const bodyOf = (idExpr: string) =>
    `coalesce((SELECT json_extract(data, '$.markdown') FROM ${bodies} WHERE id = ${idExpr}), '')`;
  // Upserts, never INSERT OR REPLACE/IGNORE: when PowerSync writes a synced row with an upsert,
  // SQLite runs the triggers of its DO UPDATE with ABORT, which overrides a trigger's OR clause.
  const indexDoc = `
    INSERT INTO search_map(doc_id) VALUES (NEW.id) ON CONFLICT(doc_id) DO UPDATE SET plain = 0;
    DELETE FROM search_fts WHERE rowid = ${rowid("NEW.id")};
    INSERT INTO search_fts(rowid, title, body)
      VALUES (${rowid("NEW.id")}, coalesce(json_extract(NEW.data, '$.title'), ''), ${bodyOf("NEW.id")});`;
  const keyDoc = `
    INSERT INTO doc_keys(doc_id, workspace_id, key)
      VALUES (NEW.id, json_extract(NEW.data, '$.workspace_id'), ${titleKey("NEW.data")})
      ON CONFLICT(doc_id) DO UPDATE SET workspace_id = excluded.workspace_id, key = excluded.key;`;
  const field = (name: string) => `json_extract(NEW.data, '$.${name}')`;
  const props = `CASE WHEN json_valid(${field("properties")}) THEN jsonb(${field("properties")}) ELSE jsonb('{}') END`;
  const propsColumns = [
    "workspace_id",
    "parent_id",
    "title",
    "sort_key",
    "props",
    "created_at",
    "updated_at",
    "created_by",
    "updated_by",
    "deleted_at",
    "gram_text",
  ];
  const propsDoc = `
    INSERT INTO doc_props(id, ${propsColumns.join(", ")})
    VALUES (NEW.id, ${field("workspace_id")}, ${field("parent_id")}, coalesce(${field("title")}, ''),
      coalesce(${field("sort_key")}, ''), ${props}, ${field("created_at")}, ${field("updated_at")},
      ${field("created_by")}, ${field("updated_by")}, ${field("deleted_at")}, ${gramText(field("title"))})
    ON CONFLICT(id) DO UPDATE SET ${propsColumns.map((c) => `${c} = excluded.${c}`).join(", ")};`;
  const setTitle = `
    UPDATE search_fts SET title = coalesce(json_extract(NEW.data, '$.title'), '')
      WHERE rowid = ${rowid("NEW.id")};`;
  const setBody = `
    UPDATE search_fts SET body = coalesce((SELECT words FROM search_words WHERE doc_id = NEW.id),
      json_extract(NEW.data, '$.markdown'), '') WHERE rowid = ${rowid("NEW.id")};
    UPDATE search_map SET plain = EXISTS (SELECT 1 FROM search_words WHERE doc_id = NEW.id)
      WHERE doc_id = NEW.id;
    DELETE FROM search_words WHERE doc_id = NEW.id;`;
  return [
    `CREATE TRIGGER IF NOT EXISTS lydie_search_doc_insert AFTER INSERT ON ${documents}
     BEGIN ${indexDoc} ${keyDoc} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_search_doc_update AFTER UPDATE ON ${documents}
     WHEN json_extract(OLD.data, '$.title') IS NOT json_extract(NEW.data, '$.title')
     BEGIN ${setTitle} ${keyDoc} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_search_doc_delete AFTER DELETE ON ${documents}
     BEGIN
       DELETE FROM search_fts WHERE rowid = ${rowid("OLD.id")};
       DELETE FROM search_map WHERE doc_id = OLD.id;
       DELETE FROM doc_keys WHERE doc_id = OLD.id;
       DELETE FROM doc_props WHERE id = OLD.id;
     END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_props_doc_insert AFTER INSERT ON ${documents}
     BEGIN ${propsDoc} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_props_doc_update AFTER UPDATE ON ${documents}
     WHEN OLD.data IS NOT NEW.data
     BEGIN ${propsDoc} END`,
    // A counter per parent ("" = top level), bumped by every change to one of its children: a live
    // database view re-runs only when its rows (or related rows) changed, not on every document
    // write in the workspace. Only differences matter, so it starts empty on a rebuild.
    `CREATE TRIGGER IF NOT EXISTS lydie_parent_doc_insert AFTER INSERT ON ${documents}
     BEGIN ${bumpParent("NEW")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_parent_doc_update AFTER UPDATE ON ${documents}
     WHEN OLD.data IS NOT NEW.data
     BEGIN ${bumpParent("OLD")} ${bumpParent("NEW")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_parent_doc_delete AFTER DELETE ON ${documents}
     BEGIN ${bumpParent("OLD")} END`,
    // The same per document, for its row and its body apart. A delete bumps too (the row stays),
    // so a sum over a set of documents only ever grows.
    `CREATE TRIGGER IF NOT EXISTS lydie_version_doc_insert AFTER INSERT ON ${documents}
     BEGIN ${bumpDoc("NEW", "version")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_version_doc_update AFTER UPDATE ON ${documents}
     WHEN OLD.data IS NOT NEW.data
     BEGIN ${bumpDoc("NEW", "version")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_version_doc_delete AFTER DELETE ON ${documents}
     BEGIN ${bumpDoc("OLD", "version")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_version_body_insert AFTER INSERT ON ${bodies}
     BEGIN ${bumpDoc("NEW", "body")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_version_body_update AFTER UPDATE ON ${bodies}
     WHEN OLD.data IS NOT NEW.data
     BEGIN ${bumpDoc("NEW", "body")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_version_body_delete AFTER DELETE ON ${bodies}
     BEGIN ${bumpDoc("OLD", "body")} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_search_body_insert AFTER INSERT ON ${bodies}
     BEGIN ${setBody} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_search_body_update AFTER UPDATE ON ${bodies}
     BEGIN ${setBody} END`,
    `CREATE TRIGGER IF NOT EXISTS lydie_search_body_delete AFTER DELETE ON ${bodies}
     BEGIN UPDATE search_fts SET body = '' WHERE rowid = ${rowid("OLD.id")}; END`,
  ];
}

const bumpParent = (row: "NEW" | "OLD") => `
    INSERT INTO doc_parent_versions(parent_id, version)
      VALUES (coalesce(json_extract(${row}.data, '$.parent_id'), ''), 1)
      ON CONFLICT(parent_id) DO UPDATE SET version = version + 1;`;

const bumpDoc = (row: "NEW" | "OLD", column: "version" | "body") => `
    INSERT INTO doc_versions(id, ${column}) VALUES (${row}.id, 1)
      ON CONFLICT(id) DO UPDATE SET ${column} = ${column} + 1;`;

const TRIGGERS = [
  "lydie_parent_doc_insert",
  "lydie_parent_doc_update",
  "lydie_parent_doc_delete",
  "lydie_version_doc_insert",
  "lydie_version_doc_update",
  "lydie_version_doc_delete",
  "lydie_version_body_insert",
  "lydie_version_body_update",
  "lydie_version_body_delete",
  "lydie_search_doc_insert",
  "lydie_search_doc_update",
  "lydie_search_doc_delete",
  "lydie_search_body_insert",
  "lydie_search_body_update",
  "lydie_search_body_delete",
  "lydie_props_doc_insert",
  "lydie_props_doc_update",
];

async function create(tx: LockContext, names: InternalNames): Promise<void> {
  await tx.execute(
    "CREATE TABLE IF NOT EXISTS doc_parent_versions (parent_id TEXT PRIMARY KEY, version INTEGER NOT NULL) WITHOUT ROWID",
  );
  await tx.execute(
    "CREATE TABLE IF NOT EXISTS doc_versions (id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 0, body INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID",
  );
  await tx.execute(
    "CREATE TABLE IF NOT EXISTS search_map (rowid INTEGER PRIMARY KEY, doc_id TEXT NOT NULL UNIQUE, plain INTEGER NOT NULL DEFAULT 0)",
  );
  await tx.execute(
    "CREATE INDEX IF NOT EXISTS search_map_marked ON search_map (rowid) WHERE plain = 0",
  );
  await tx.execute(
    "CREATE TABLE IF NOT EXISTS search_words (doc_id TEXT PRIMARY KEY, words TEXT NOT NULL) WITHOUT ROWID",
  );
  await tx.execute(
    `CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
       title, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`,
  );
  await tx.execute(
    "CREATE TABLE IF NOT EXISTS doc_keys (doc_id TEXT PRIMARY KEY, workspace_id TEXT, key TEXT NOT NULL) WITHOUT ROWID",
  );
  await tx.execute("CREATE INDEX IF NOT EXISTS doc_keys_key ON doc_keys (workspace_id, key)");
  await tx.execute(
    `CREATE TABLE IF NOT EXISTS doc_props (
       id TEXT PRIMARY KEY, workspace_id TEXT, parent_id TEXT, title TEXT NOT NULL,
       sort_key TEXT NOT NULL, props BLOB NOT NULL, created_at TEXT, updated_at TEXT,
       created_by TEXT, updated_by TEXT, deleted_at TEXT, gram_text TEXT NOT NULL) WITHOUT ROWID`,
  );
  await tx.execute("CREATE INDEX IF NOT EXISTS doc_props_parent ON doc_props (parent_id)");
  // `recent`, newest first without a sort: the key (id) ends every entry of a WITHOUT ROWID index.
  await tx.execute(
    "CREATE INDEX IF NOT EXISTS doc_props_recent ON doc_props (workspace_id, updated_at)",
  );
  // Links to the trash (`unresolvedLinks`): a few rows, so it costs writes almost nothing.
  await tx.execute(
    "CREATE INDEX IF NOT EXISTS doc_props_trashed ON doc_props (workspace_id) WHERE deleted_at IS NOT NULL",
  );
  for (const sql of triggerStatements(names)) await tx.execute(sql);
}

async function drop(tx: LockContext): Promise<void> {
  for (const name of TRIGGERS) await tx.execute(`DROP TRIGGER IF EXISTS ${name}`);
  for (const name of DERIVED_TABLES) await tx.execute(`DROP TABLE IF EXISTS ${name}`);
}

async function populate(tx: LockContext, names: InternalNames): Promise<void> {
  await tx.execute("INSERT INTO search_map(doc_id) SELECT id FROM documents");
  await tx.execute(
    `INSERT INTO search_fts(rowid, title, body)
     SELECT m.rowid, coalesce(d.title, ''), coalesce(b.markdown, '')
     FROM documents d
     JOIN search_map m ON m.doc_id = d.id
     LEFT JOIN document_bodies b ON b.id = d.id`,
  );
  await tx.execute(
    `INSERT INTO doc_keys(doc_id, workspace_id, key)
     SELECT id, json_extract(data, '$.workspace_id'), ${titleKey("data")} FROM ${names.documents}`,
  );
  await tx.execute(
    `INSERT INTO doc_props(id, workspace_id, parent_id, title, sort_key, props, created_at,
       updated_at, created_by, updated_by, deleted_at, gram_text)
     SELECT id, workspace_id, parent_id, coalesce(title, ''), coalesce(sort_key, ''),
       CASE WHEN json_valid(properties) THEN jsonb(properties) ELSE jsonb('{}') END,
       created_at, updated_at, created_by, updated_by, deleted_at, ${gramText("title")}
     FROM documents`,
  );
}

async function rebuildIn(tx: LockContext, names: InternalNames): Promise<void> {
  await drop(tx);
  await create(tx, names);
  await populate(tx, names);
  await tx.execute(
    "INSERT OR REPLACE INTO lydie_meta(key, value) VALUES ('derived_version', ?), ('derived_for', ?)",
    [String(DERIVED_VERSION), names.documents],
  );
}

// Version 7's index stays as it is, with every page marked: indexing them all again here would keep the
// workspace from opening.
async function upgradeFrom7(tx: LockContext, names: InternalNames): Promise<void> {
  for (const name of TRIGGERS.filter((trigger) => trigger.startsWith("lydie_search_")))
    await tx.execute(`DROP TRIGGER IF EXISTS ${name}`);
  await tx.execute("ALTER TABLE search_map ADD COLUMN plain INTEGER NOT NULL DEFAULT 0");
  await create(tx, names);
  await tx.execute("UPDATE lydie_meta SET value = ? WHERE key = 'derived_version'", [
    String(DERIVED_VERSION),
  ]);
}

// What opening needs to know, in two reads (each statement is a round trip to the database
// worker): which of the store's tables and triggers exist, and the versions it recorded.
export type StoreMeta = {
  tables: ReadonlySet<string>;
  triggers: ReadonlySet<string>;
  values: Readonly<Record<string, string>>;
};

export async function readMeta(tx: LockContext): Promise<StoreMeta> {
  const objects = await tx.getAll<{ type: string; name: string }>(
    `SELECT type, name FROM sqlite_master
     WHERE (type = 'table' AND name IN ('lydie_meta', 'search_fts'))
        OR (type = 'trigger' AND name LIKE 'lydie\\_%' ESCAPE '\\')`,
  );
  const of = (type: string) => new Set(objects.filter((o) => o.type === type).map((o) => o.name));
  const tables = of("table");
  const rows = tables.has("lydie_meta")
    ? await tx.getAll<{ key: string; value: string }>(
        "SELECT key, value FROM lydie_meta WHERE key IN ('schema_version', 'derived_version', 'derived_for')",
      )
    : [];
  return {
    tables,
    triggers: of("trigger"),
    values: Object.fromEntries(rows.map((r) => [r.key, r.value])),
  };
}

// Creates the derived objects, and rebuilds them if they are missing, from an older version, or were
// built for the other mode's internal tables. Runs inside the migration transaction. `meta` is
// what the open read before any migration ran.
export async function ensureDerivedIn(
  tx: LockContext,
  names: InternalNames,
  meta?: StoreMeta,
): Promise<void> {
  const current = meta ?? (await readMeta(tx));
  if (!current.tables.has("lydie_meta")) {
    await tx.execute("CREATE TABLE IF NOT EXISTS lydie_meta (key TEXT PRIMARY KEY, value TEXT)");
  }
  const isBuilt =
    current.tables.has("search_fts") && current.values.derived_for === names.documents;
  if (isBuilt && current.values.derived_version === "7") await upgradeFrom7(tx, names);
  else if (!isBuilt || current.values.derived_version !== String(DERIVED_VERSION)) {
    await rebuildIn(tx, names);
  } else if (TRIGGERS.some((name) => !current.triggers.has(name))) {
    // Current, but a trigger is missing: create whatever is.
    await create(tx, names);
  }
}
