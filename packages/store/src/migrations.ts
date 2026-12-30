import type { CommonPowerSyncDatabase, LockContext } from "@powersync/common";

import { ensureDerivedIn, internalNames, readMeta } from "./derived.ts";
import type { StoreMeta } from "./derived.ts";
import { repairRelationLinks } from "./repair-links.ts";
import { renumberDuplicates } from "./repair-unique-ids.ts";
import type { StoreMode } from "./schema.ts";
import { createUniqueNumbers } from "./unique-numbers.ts";

// Versioned migrations for the local database. PowerSync owns the views over its JSON tables and
// rebuilds them from the schema at every open, so adding or removing a column there needs no
// migration. Migrations cover everything else: plain tables (PLAIN_TABLES), data transforms, and
// then the derived search objects (derived.ts). See AGENTS.md, "Migrations", for the rules.

export type MigrationContext = {
  mode: StoreMode;
  // PowerSync's internal table behind a view, e.g. `ps_data_local__links`. Data transforms on
  // synced tables write here: writing through the view would queue the change for upload.
  internal(table: string): string;
};

export type Migration = {
  // 1, 2, 3, … in order, never reused or reordered.
  version: number;
  name: string;
  // Runs inside the open transaction, together with every other pending migration. Must be
  // idempotent (IF NOT EXISTS, guarded UPDATEs): a fixture or a half-written database may already
  // have part of it.
  up(tx: LockContext, ctx: MigrationContext): Promise<void>;
};

export class StoreVersionError extends Error {
  readonly code = "newer_database";
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(
      `This database was written by a newer version of Lydie (schema ${found}; this version ` +
        `understands up to ${supported}). Update Lydie to open it.`,
    );
    this.name = "StoreVersionError";
  }
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "baseline: metadata table",
    async up(tx) {
      await tx.execute("CREATE TABLE IF NOT EXISTS lydie_meta (key TEXT PRIMARY KEY, value TEXT)");
    },
  },
  {
    version: 2,
    name: "device tables: history journal, blocks, uploads, conflicts, layouts",
    async up(tx) {
      // Every applied operation, kept after upload so agent sessions can be listed and undone.
      await tx.execute(`CREATE TABLE IF NOT EXISTS op_history (
        id TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        input TEXT NOT NULL,
        inverse TEXT,
        touches TEXT NOT NULL,
        actor TEXT NOT NULL,
        session_id TEXT,
        group_id TEXT NOT NULL,
        scope TEXT,
        workspace_id TEXT,
        created_at TEXT NOT NULL,
        undone_at TEXT
      )`);
      await tx.execute(
        "CREATE INDEX IF NOT EXISTS op_history_session ON op_history (session_id, id) WHERE session_id IS NOT NULL",
      );
      // Blocks with a ^id, derived from bodies by the runtime's extractor.
      await tx.execute(`CREATE TABLE IF NOT EXISTS blocks (
        doc_id TEXT NOT NULL,
        block_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        ord INTEGER NOT NULL,
        PRIMARY KEY (doc_id, block_id)
      ) WITHOUT ROWID`);
      // Upload state of attachment bytes (id = attachment id).
      await tx.execute(`CREATE TABLE IF NOT EXISTS attachment_uploads (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK (state IN ('local', 'uploading', 'uploaded', 'failed')),
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`);
      // Documents whose sync or file reconciliation needs the user (id = document id).
      await tx.execute(`CREATE TABLE IF NOT EXISTS doc_conflicts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        details TEXT,
        detected_at TEXT NOT NULL
      )`);
      // Window/tab layout per device (never synced).
      await tx.execute(`CREATE TABLE IF NOT EXISTS device_layouts (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
    },
  },
  // 3, 5, 7 and 8 reshaped data from before the first release (2.0.0-alpha.1, at version 10):
  // links' kind and syntax, a notifications inbox added and removed again, ULIDs rewritten as
  // UUIDs. No released database needs them, so they are empty steps.
  { version: 3, name: "links: split kind into kind (link|embed) and syntax", async up() {} },
  {
    version: 4,
    // The new tables are PowerSync tables (no SQL needed) and doc_props is derived (rebuilt by
    // DERIVED_VERSION). The version bump matters on its own: an older app must refuse this file,
    // or opening it would drop the local-only tables it does not know (the databases' schemas).
    name: "databases and team tables; doc_props for database views",
    async up() {},
  },
  { version: 5, name: "notifications inbox and its pending marks", async up() {} },
  {
    version: 6,
    // Added for a `comments` table that was removed again. Kept: databases that opened at version 6
    // must stay openable, and an empty step changes nothing.
    name: "comments",
    async up() {},
  },
  { version: 7, name: "remove the notifications inbox", async up() {} },
  { version: 8, name: "ids: ULIDs rewritten as UUIDs", async up() {} },
  {
    version: 9,
    // The workspace activity log (@lydie/runtime activity.ts): coalesced rows people read, unlike
    // op_history. Device-only; pruned at open (store.ts).
    name: "activity log",
    async up(tx) {
      await tx.execute(`CREATE TABLE IF NOT EXISTS activity (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_ref TEXT NOT NULL,
        session_id TEXT,
        type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_title TEXT,
        data TEXT NOT NULL,
        count INTEGER NOT NULL,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL
      )`);
      // The coalescing lookup (newest row for one key) and the newest-first list.
      await tx.execute(
        "CREATE INDEX IF NOT EXISTS activity_key ON activity (workspace_id, target_id, type, actor_ref, session_id, last_at)",
      );
      await tx.execute(
        "CREATE INDEX IF NOT EXISTS activity_recent ON activity (workspace_id, last_at, id)",
      );
    },
  },
  {
    version: 10,
    // `threads` is a PowerSync table (no SQL). The bump keeps an older app from opening the file
    // and dropping a table it does not know.
    name: "threads: notes and comments beside a document",
    async up() {},
  },
  {
    version: 11,
    // `share_links` is a PowerSync table (no SQL); bumped for the same reason as 10.
    name: "share_links: which pages are on the web",
    async up() {},
  },
  {
    version: 12,
    // Snapshot version history of a workspace without a folder (versions.ts): the record as
    // JSON and the body as text. Device-only; the snapshot provider prunes it per document.
    name: "document versions",
    async up(tx) {
      await tx.execute(`CREATE TABLE IF NOT EXISTS document_versions (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        ord INTEGER NOT NULL,
        meta TEXT NOT NULL,
        markdown TEXT NOT NULL
      )`);
      await tx.execute(
        "CREATE INDEX IF NOT EXISTS document_versions_doc ON document_versions (document_id, ord)",
      );
    },
  },
  {
    version: 13,
    // `favorites` is a PowerSync table (no SQL); bumped for the same reason as 10.
    name: "favorites: a person's favorite documents",
    async up() {},
  },
  {
    version: 14,
    name: "links of relations say what the rows say, and every row has a unique id of its own",
    async up(tx, { mode }) {
      if (mode !== "local") return;
      await repairRelationLinks(tx);
      await renumberDuplicates(tx);
    },
  },
  {
    version: 15,
    name: "the numbers of unique ids, in order",
    up: (tx, ctx) =>
      createUniqueNumbers(tx, {
        documents: ctx.internal("documents"),
        properties: ctx.internal("database_properties"),
      }),
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;

function versionOf(meta: StoreMeta): number {
  return Number(meta.values.schema_version ?? 0);
}

export function assertOpenable(found: number, supported = SCHEMA_VERSION): void {
  if (found > supported) throw new StoreVersionError(found, supported);
}

// Brings the database to SCHEMA_VERSION, then makes sure the derived objects are current, all in
// one transaction: a failure leaves the database exactly as it was.
export async function migrate(
  db: CommonPowerSyncDatabase,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<{ from: number; to: number }> {
  checkOrder(migrations);
  const names = internalNames(db);
  const mode: StoreMode = names.documents.startsWith("ps_data_local__") ? "local" : "synced";
  const ctx: MigrationContext = {
    mode,
    internal(table) {
      const found = db.schema.tables.find((t) => t.name === table);
      if (!found) throw new Error(`No "${table}" table in the schema`);
      return found.internalName;
    },
  };
  const latest = migrations.at(-1)?.version ?? 0;
  return db.writeTransaction(async (tx) => {
    // An up-to-date database is two reads: this and nothing else.
    const meta = await readMeta(tx);
    const from = versionOf(meta);
    assertOpenable(from, latest);
    const pending = migrations.filter((m) => m.version > from);
    for (const migration of pending) await migration.up(tx, ctx);
    if (!meta.tables.has("lydie_meta")) {
      await tx.execute("CREATE TABLE IF NOT EXISTS lydie_meta (key TEXT PRIMARY KEY, value TEXT)");
    }
    // Written only when it changes: opening an up-to-date database writes nothing, so it still
    // opens (read-only in effect) when the disk is full (LYD-279).
    if (meta.values.schema_version !== String(latest)) {
      await tx.execute(
        "INSERT OR REPLACE INTO lydie_meta(key, value) VALUES ('schema_version', ?)",
        [String(latest)],
      );
    }
    // Migrations may have changed what `meta` says.
    await ensureDerivedIn(tx, names, pending.length === 0 ? meta : undefined);
    return { from, to: latest };
  });
}

function checkOrder(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`Migration "${m.name}" has version ${m.version}; expected ${i + 1}`);
    }
  });
}
