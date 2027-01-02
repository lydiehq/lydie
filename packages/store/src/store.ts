import type {
  AppliedOperation,
  Backlink,
  DocConflict,
  OutgoingLink,
  SearchHit,
  TreeEntry,
  ViewResult,
  ViewType,
} from "@lydie/contract";
import { uuidFloor } from "@lydie/contract";
import type { ViewParams } from "@lydie/contract/collection";
import type { Db, DbTx, LinkRow, Search, VersionStore } from "@lydie/runtime";
import type { CommonPowerSyncDatabase, LockContext } from "@powersync/common";

import type { KeptViews } from "./arranged.ts";
import { createChanges } from "./changes.ts";
import { coalescedRerun, DEFAULT_COALESCE_MS } from "./coalesce.ts";
import { createViews } from "./live-view.ts";
import type { LiveView } from "./live-view.ts";
import { migrate } from "./migrations.ts";
import { indexPlainText } from "./plain-text.ts";
import { createDbPort, createSearchPort, linksAround, sqlOf } from "./ports.ts";
import { queries } from "./queries.ts";
import type { StoreQuery, TreeOptions } from "./queries.ts";
import { toAppliedOperation } from "./rows.ts";
import type { DocWithBody } from "./rows.ts";
import { PLAIN_TABLES } from "./schema.ts";
import type { StoreMode } from "./schema.ts";
import { createStatus } from "./status.ts";
import type { StatusSource, StoreStatus } from "./status.ts";
import { createVersionStore } from "./versions.ts";
import { createYjsStore } from "./yjs.ts";
import type { YjsStore } from "./yjs.ts";

export type FileIndexEntry = {
  // Document id.
  id: string;
  workspaceId: string;
  // Vault-relative path with forward slashes.
  path: string;
  mtime: number;
  size: number;
  hash: string;
  // Last-agreed Markdown, the base for three-way merges. null when unknown.
  lca: string | null;
  indexedAt: string;
};

// "failed" is retried; "rejected" (the server will never take these bytes) is not, and does not
// count as pending.
export type UploadState = "local" | "uploading" | "uploaded" | "failed" | "rejected";

// The table's CHECK predates "rejected": it is stored as "failed" with this prefix on the error.
const REJECTED_PREFIX = "rejected: ";
const IS_REJECTED = `(state = 'failed' AND error LIKE '${REJECTED_PREFIX}%')`;

export type AttachmentUpload = {
  id: string;
  state: UploadState;
  error: string | null;
  attempts: number;
  updatedAt: string;
};

export type { DocConflict };

// What a live query holds at any moment. The same shape everywhere (store.live, React hooks).
export type LiveState<T> = {
  // Rows keep their object identity while unchanged, so `memo` row components skip re-rendering.
  data: readonly T[];
  isLoading: boolean;
  error: Error | undefined;
};

// A framework-free live query; `subscribe`/`state` fit React's useSyncExternalStore.
export type LiveQuery<T> = {
  readonly state: LiveState<T>;
  subscribe(listener: () => void): () => void;
  close(): Promise<void>;
};

export type WatchOptions = {
  // Re-run window. `live`/`liveView`: the first change after a quiet window re-runs at once (a
  // single edit paints in the same frame), later changes in the window collapse into one run at
  // its end (see coalesce.ts). Default `watchThrottleMs` of the store, else 0.
  throttleMs?: number;
};

export type Store = {
  // Escape hatch for the sync peer (connect, upload queue). UI code must not use it.
  readonly db: CommonPowerSyncDatabase;
  readonly mode: StoreMode;
  // Ports for `createRuntime({ ...store.ports, actor })`.
  readonly ports: { db: Db; search: Search };

  getDoc(id: string, options?: { includeBody?: boolean }): Promise<DocWithBody | null>;
  listTree(workspaceId: string, options?: TreeOptions): Promise<TreeEntry[]>;
  search(workspaceId: string, query: string, options?: { limit?: number }): Promise<SearchHit[]>;
  backlinks(id: string): Promise<Backlink[]>;
  // Links out of a document with what they resolve to (live: `live(queries.outgoingLinks(id))`).
  outgoingLinks(sourceId: string): Promise<OutgoingLink[]>;
  // The links from or to any of these documents, without those of other documents in the trash.
  linksAround(ids: readonly string[]): Promise<LinkRow[]>;

  query<T>(query: StoreQuery<T>): Promise<T[]>;
  // A live query. Unchanged rows keep their object identity between emissions. Call `close()`.
  live<T>(query: StoreQuery<T>, options?: WatchOptions): LiveQuery<T>;

  // A database view's rows (filtered, sorted, grouped, windowed) with group counts. See
  // live-view.ts; the same semantics as the `database.query` operation.
  queryView(params: ViewParams): Promise<ViewResult & { viewType: ViewType }>;
  // Live form: re-runs when documents or the database's schema/views change. Call `close()`.
  liveView(params: ViewParams, options?: WatchOptions): LiveView;

  // Sync status, pending uploads, conflicts. "local-only" when sync is off.
  readonly status: {
    get: () => StoreStatus;
    subscribe: (listener: (status: StoreStatus) => void) => () => void;
  };

  fileIndex: {
    list(workspaceId: string): Promise<FileIndexEntry[]>;
    // Many entries in one transaction (an index of a whole folder).
    // A function is called inside the transaction, so it sees what committed before.
    putMany(entries: readonly FileIndexEntry[] | (() => readonly FileIndexEntry[])): Promise<void>;
    // Puts `mark` in place of what stands before the first ":" of these entries' hashes, and adds
    // those that are not there. Their texts are not written again.
    // With `within`, in that transaction.
    markMany(entries: readonly FileIndexEntry[], mark: string, within?: DbTx): Promise<void>;
    remove(id: string): Promise<void>;
    removeMany(ids: readonly string[]): Promise<void>;
  };

  oplog: {
    // Oldest first.
    // `operation`: only those of this kind.
    list(options?: { limit?: number; operation?: string }): Promise<AppliedOperation[]>;
    remove(ids: readonly string[]): Promise<void>;
    // Whether the queue is empty, without reading an entry (the sync connector asks between
    // batches).
    isEmpty(): Promise<boolean>;
    // By entry, the title of the page it changed: as it was then, else as it is now. Null for a page
    // that is not there any more, or an entry about several.
    titles(ids: readonly string[]): Promise<ReadonlyMap<string, string | null>>;
  };

  // Small values kept with the database, such as which extractor indexed its bodies. Local to
  // this database: never synced. Kept apart from the store's own entries in the same table.
  meta: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
  };

  // Upload state of attachment bytes. Rows start "local" when the attachment is created; the sync
  // peer moves them along.
  uploads: {
    get(id: string): Promise<AttachmentUpload | null>;
    // "pending": those still to be sent.
    list(options?: { state?: UploadState | "pending" }): Promise<AttachmentUpload[]>;
    set(id: string, state: UploadState, error?: string | null): Promise<void>;
    remove(id: string): Promise<void>;
  };

  // Per-document conflict flags raised by the sync peer or the file bridge.
  conflicts: {
    list(workspaceId: string): Promise<DocConflict[]>;
    set(conflict: Omit<DocConflict, "detectedAt"> & { detectedAt?: string }): Promise<void>;
    clear(id: string): Promise<void>;
  };

  // Locally persisted Yjs updates of collaborative bodies (structurally @lydie/sync's
  // YjsPersistence), so offline edits survive restarts. Device-only, never synced.
  readonly yjs: YjsStore;

  // Snapshots of bodies for version history where there is no folder to keep them beside:
  // `createRuntime({ versions: createSnapshotVersions(store.versions) })`. Device-only.
  readonly versions: VersionStore;

  // A local workspace's own row (a folder's, this browser's), which `workspace.get` and
  // `workspace.rename` read. Writes the name, adding the row if there is none. A cloud
  // workspace's row comes from sync.
  workspaces: {
    put(row: { id: string; name: string; slug?: string | null }): Promise<void>;
  };

  // Device-local window/tab layouts (JSON), never synced. See `@lydie/runtime/layout`.
  layouts: {
    load(id: string): Promise<unknown>;
    save(id: string, state: unknown): Promise<void>;
    remove(id: string): Promise<void>;
  };

  // Housekeeping kept off the open path (pruning the history journal and the activity log;
  // emptying a local store's upload queue), started `maintenanceDelayMs` after open. Settles
  // when it is done, or at `close()` if it never started. Never rejects.
  readonly maintenance: Promise<void>;
  // Gives the pages the search index still has as Markdown their words, after `maintenance`. Resolves with
  // how many there were, or stops at `close()`. Never rejects.
  indexPlainText(textOf: (markdown: string) => string): Promise<number>;

  close(): Promise<void>;
};

const FILE_INDEX_COLUMNS = "id, workspace_id, path, mtime, size, hash, lca, indexed_at";

function toFileIndexEntry(row: Record<string, unknown>): FileIndexEntry {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    path: String(row.path),
    mtime: Number(row.mtime),
    size: Number(row.size),
    hash: String(row.hash),
    lca: (row.lca as string | null) ?? null,
    indexedAt: String(row.indexed_at),
  };
}

function toUpload(row: Record<string, unknown>): AttachmentUpload {
  const error = (row.error as string | null) ?? null;
  const rejected = row.state === "failed" && error?.startsWith(REJECTED_PREFIX) === true;
  return {
    id: String(row.id),
    state: rejected ? "rejected" : (row.state as UploadState),
    error: rejected ? error!.slice(REJECTED_PREFIX.length) : error,
    attempts: Number(row.attempts),
    updatedAt: String(row.updated_at),
  };
}

export type CreateStoreOptions = {
  // Applied to `live`/`liveView` when not given per query (see WatchOptions).
  watchThrottleMs?: number;
  // The history journal (agent sessions, session undo) keeps this much; pruned after open
  // (`maintenance`). Default: 30 days and at most 50,000 entries.
  historyRetention?: { days?: number; maxEntries?: number };
  // The activity log keeps rows whose last change is this recent; pruned after open. Default 180.
  activityRetentionDays?: number;
  // How long after open `Store.maintenance` starts, so the first paint does not wait for it (in
  // the browser every read shares the one connection). Default 2000.
  maintenanceDelayMs?: number;
};

const MAINTENANCE_DELAY_MS = 2000;

async function pruneHistory(
  db: CommonPowerSyncDatabase,
  retention: CreateStoreOptions["historyRetention"],
): Promise<void> {
  const days = retention?.days ?? 30;
  const maxEntries = retention?.maxEntries ?? 50_000;
  await db.writeTransaction(async (tx) => {
    await tx.execute("DELETE FROM op_history WHERE id < ?", [
      uuidFloor(Date.now() - days * 86_400_000),
    ]);
    await tx.execute(
      `DELETE FROM op_history WHERE id < (SELECT id FROM op_history ORDER BY id DESC LIMIT 1 OFFSET ?)`,
      [maxEntries - 1],
    );
  });
}

// Per workspace through `activity_recent` (workspace_id, last_at), not by reading every row: the
// workspaces are found by skipping along that index (the smallest id after the previous one).
async function pruneActivity(db: CommonPowerSyncDatabase, days = 180): Promise<void> {
  await db.execute(
    `WITH RECURSIVE ws(id) AS (
       SELECT min(workspace_id) FROM activity
       UNION ALL
       SELECT (SELECT min(workspace_id) FROM activity WHERE workspace_id > ws.id) FROM ws
       WHERE ws.id IS NOT NULL
     )
     DELETE FROM activity WHERE workspace_id IN (SELECT id FROM ws) AND last_at < ?`,
    [new Date(Date.now() - days * 86_400_000).toISOString()],
  );
}

async function maintain(
  db: CommonPowerSyncDatabase,
  mode: StoreMode,
  options: CreateStoreOptions,
): Promise<void> {
  await pruneHistory(db, options.historyRetention);
  await pruneActivity(db, options.activityRetentionDays);
  // Local-only: nothing uploads, so the queue is not kept (older databases may still hold rows).
  if (mode === "local") await db.execute("DELETE FROM operation_log");
}

// `close` first waits for the opening, and so gives up on a database whose opening failed: its connection
// stayed open, and a timer went on writing to it every two minutes.
async function closeUnopened(db: CommonPowerSyncDatabase): Promise<void> {
  const parts = db as unknown as { triggersImpl?: { dispose(): void } };
  parts.triggersImpl?.dispose();
  try {
    await db.close();
  } catch {
    await Promise.resolve(db.database.close()).catch(() => {});
  }
}

// Wraps an opened PowerSync database (from `@lydie/store/node` or `@lydie/store/web`) whose schema
// came from `createSchema`. Runs the migrations, which also keep the derived tables current.
// The database is closed when that fails.
// Never calls `connect()`.
export async function createStore(
  db: CommonPowerSyncDatabase,
  options: CreateStoreOptions = {},
): Promise<Store> {
  try {
    await db.init();
    await migrate(db);
  } catch (error) {
    await closeUnopened(db);
    throw error;
  }
  const mode: StoreMode = db.schema.tables.find((t) => t.name === "documents")?.localOnly
    ? "local"
    : "synced";

  let maintenanceTimer: ReturnType<typeof setTimeout> | null = null;
  let skipMaintenance = () => {};
  let stopped = false;
  let stopPause = () => {};
  let indexing: Promise<number> | null = null;
  const maintenance = new Promise<void>((resolve) => {
    skipMaintenance = resolve;
    maintenanceTimer = setTimeout(() => {
      maintenanceTimer = null;
      maintain(db, mode, options)
        // Closing, or the disk is full: the next open tries again.
        .catch(() => {})
        .finally(resolve);
    }, options.maintenanceDelayMs ?? MAINTENANCE_DELAY_MS);
    // Node: a CLI that is done does not wait for it.
    (maintenanceTimer as { unref?: () => void }).unref?.();
  });

  const changes = createChanges(db, [...db.schema.tables.map((t) => t.name), ...PLAIN_TABLES]);

  const run = async <T>(q: StoreQuery<T>) =>
    (await db.getAll<Record<string, unknown>>(q.sql, [...q.parameters])).map(q.map);

  const coalesceMs = (watchOptions?: WatchOptions) =>
    watchOptions?.throttleMs ?? options.watchThrottleMs ?? DEFAULT_COALESCE_MS;

  // A live query: re-runs on changes to its `tables` (coalesced, see coalesce.ts) and keeps
  // unchanged rows (same key, same content) as the same objects. With a guard, a change to only
  // its tables re-runs the query only if the guard's value moved (see changes.ts).
  const live = <T>(q: StoreQuery<T>, watchOptions?: WatchOptions): LiveQuery<T> => {
    const listeners = new Set<() => void>();
    let state: LiveState<T> = { data: [], isLoading: true, error: undefined };
    let previous = new Map<string, { row: T; content: string }>();
    let closed = false;
    // A change the guard does not answer for came in since the last run started.
    let unguarded = true;
    // The guard's value read just before the rows were; null when not read (it is not read
    // before a full run, so the first guarded change after one runs the query once more).
    let mark: string | null = null;
    const content = q.content ?? ((row: T) => JSON.stringify(row));
    const emit = () => {
      for (const listener of listeners) listener();
    };
    const onChange = (changed: readonly string[]) => {
      if (!q.guard || changed.some((t) => !q.guard!.tables.includes(t))) unguarded = true;
      rerun.changed();
    };
    const rerun = coalescedRerun(async () => {
      const full = unguarded || !q.guard || state.isLoading || state.error !== undefined;
      unguarded = false;
      try {
        if (full) {
          mark = null;
        } else {
          let now: string | null = null;
          try {
            now = await changes.read(q.guard!);
          } catch {
            // Fall back to running the query.
          }
          if (closed) return;
          if (now !== null && now === mark) return;
          mark = now;
        }
        const rows = await run(q);
        if (closed) return;
        const seen = new Map<string, { row: T; content: string }>();
        const data = rows.map((row) => {
          const key = q.key(row);
          const text = content(row);
          const old = previous.get(key);
          const kept = old && old.content === text ? old.row : row;
          seen.set(key, { row: kept, content: text });
          return kept;
        });
        previous = seen;
        const changed =
          state.isLoading ||
          state.error !== undefined ||
          data.length !== state.data.length ||
          data.some((row, i) => row !== state.data[i]);
        if (!changed) return;
        state = { data, isLoading: false, error: undefined };
      } catch (error) {
        if (closed) return;
        state = {
          ...state,
          isLoading: false,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
      emit();
    }, coalesceMs(watchOptions));
    const offChange = changes.watch(q.tables, onChange);
    rerun.changed();
    return {
      get state() {
        return state;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async close() {
        closed = true;
        rerun.dispose();
        offChange();
        listeners.clear();
      },
    };
  };

  const counts: StatusSource["counts"] = async () => {
    const row = await db.get<{ ops: number; files: number; conflicts: number }>(
      `SELECT (SELECT count(*) FROM operation_log) AS ops,
              (SELECT count(*) FROM attachment_uploads
                 WHERE state != 'uploaded' AND NOT ${IS_REJECTED}) AS files,
              (SELECT count(*) FROM doc_conflicts) AS conflicts`,
    );
    return { ops: Number(row.ops), files: Number(row.files), conflicts: Number(row.conflicts) };
  };
  const status = createStatus({
    mode,
    counts,
    onTables: (tables, listener) =>
      // Counts for the status bar: no need to re-count after every commit of a burst.
      db.onChange(
        { onChange: listener },
        { tables: [...tables], throttleMs: options.watchThrottleMs ?? 100 },
      ),
    current: () => db.currentStatus,
    onSyncStatus: (listener) => db.registerListener({ statusChanged: listener }),
  });

  const kept: KeptViews = new Map();
  const views = createViews(db, kept);

  let closing: Promise<void> | null = null;
  const store: Store = {
    db,
    mode,
    ports: {
      db: createDbPort(db, { uploadQueue: mode === "synced", kept }),
      search: createSearchPort(db),
    },

    async getDoc(id, getOptions) {
      return (await run(queries.getDoc(id, getOptions)))[0] ?? null;
    },
    listTree: (workspaceId, treeOptions) => run(queries.listTree(workspaceId, treeOptions)),
    search: (workspaceId, text, searchOptions) =>
      run(queries.search(workspaceId, text, searchOptions)),
    backlinks: (id) => run(queries.backlinks(id)),
    outgoingLinks: (sourceId) => run(queries.outgoingLinks(sourceId)),
    linksAround: (ids) => linksAround(db, ids),

    query: run,
    live,
    queryView: views.queryView,
    yjs: createYjsStore(db),
    versions: createVersionStore(db),
    liveView: (params, viewOptions) =>
      views.liveView(params, {
        throttleMs: coalesceMs(viewOptions),
      }),
    status,

    fileIndex: {
      async list(workspaceId) {
        const rows = await db.getAll<Record<string, unknown>>(
          `SELECT ${FILE_INDEX_COLUMNS} FROM file_index WHERE workspace_id = ? ORDER BY path`,
          [workspaceId],
        );
        return rows.map(toFileIndexEntry);
      },
      async putMany(entries) {
        if (typeof entries !== "function" && entries.length === 0) return;
        await db.writeTransaction(async (tx) => {
          const rows = JSON.stringify(typeof entries === "function" ? entries() : entries);
          await tx.execute(
            "DELETE FROM file_index WHERE id IN (SELECT value ->> 'id' FROM json_each(?))",
            [rows],
          );
          await tx.execute(
            `INSERT INTO file_index (${FILE_INDEX_COLUMNS})
             SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'path', value ->> 'mtime',
                    value ->> 'size', value ->> 'hash', value ->> 'lca', value ->> 'indexedAt'
             FROM json_each(?)`,
            [rows],
          );
        });
      },
      async markMany(entries, mark, within) {
        if (entries.length === 0) return;
        const rows = JSON.stringify(entries);
        const write = async (tx: LockContext) => {
          await tx.execute(
            `UPDATE file_index SET hash = ? || substr(hash, instr(hash, ':'))
             WHERE id IN (SELECT value ->> 'id' FROM json_each(?))`,
            [mark, rows],
          );
          await tx.execute(
            `INSERT INTO file_index (${FILE_INDEX_COLUMNS})
             SELECT value ->> 'id', value ->> 'workspaceId', value ->> 'path', value ->> 'mtime',
                    value ->> 'size', value ->> 'hash', value ->> 'lca', value ->> 'indexedAt'
             FROM json_each(?)
             WHERE value ->> 'id' NOT IN (SELECT id FROM file_index)`,
            [rows],
          );
        };
        await (within ? write(sqlOf.get(within)!) : db.writeTransaction(write));
      },
      async remove(id) {
        await db.execute("DELETE FROM file_index WHERE id = ?", [id]);
      },
      async removeMany(ids) {
        if (ids.length === 0) return;
        await db.execute("DELETE FROM file_index WHERE id IN (SELECT value FROM json_each(?))", [
          JSON.stringify(ids),
        ]);
      },
    },

    meta: {
      async get(key) {
        const row = await db.getOptional<{ value: string }>(
          "SELECT value FROM lydie_meta WHERE key = ?",
          [`app:${key}`],
        );
        return row?.value ?? null;
      },
      async set(key, value) {
        await db.execute("INSERT OR REPLACE INTO lydie_meta(key, value) VALUES (?, ?)", [
          `app:${key}`,
          value,
        ]);
      },
    },

    oplog: {
      async list(listOptions) {
        const rows = await db.getAll<Record<string, unknown>>(
          `SELECT id, operation, input, actor, session_id, workspace_id, created_at, version
           FROM operation_log ${listOptions?.operation ? "WHERE operation = ?" : ""}
           ORDER BY id LIMIT ?`,
          [...(listOptions?.operation ? [listOptions.operation] : []), listOptions?.limit ?? -1],
        );
        return rows.map(toAppliedOperation);
      },
      async remove(ids) {
        if (ids.length === 0) return;
        await db.execute("DELETE FROM operation_log WHERE id IN (SELECT value FROM json_each(?))", [
          JSON.stringify(ids),
        ]);
      },
      async isEmpty() {
        return (await db.getOptional("SELECT 1 FROM operation_log LIMIT 1")) === null;
      },
      async titles(ids) {
        const rows = await db.getAll<{ id: string; title: string | null }>(
          `SELECT l.id, coalesce(l.title, d.title) AS title
           FROM operation_log l LEFT JOIN documents d ON d.id = json_extract(l.input, '$.id')
           WHERE l.id IN (SELECT value FROM json_each(?))`,
          [JSON.stringify(ids)],
        );
        return new Map(rows.map((row) => [row.id, row.title]));
      },
    },

    uploads: {
      async get(id) {
        const row = await db.getOptional<Record<string, unknown>>(
          "SELECT id, state, error, attempts, updated_at FROM attachment_uploads WHERE id = ?",
          [id],
        );
        return row ? toUpload(row) : null;
      },
      async list(listOptions) {
        const state = listOptions?.state;
        const where =
          state === undefined
            ? ""
            : state === "pending"
              ? `WHERE state != 'uploaded' AND NOT ${IS_REJECTED}`
              : state === "rejected"
                ? `WHERE ${IS_REJECTED}`
                : state === "failed"
                  ? `WHERE state = 'failed' AND NOT ${IS_REJECTED}`
                  : "WHERE state = ?";
        const rows = await db.getAll<Record<string, unknown>>(
          `SELECT id, state, error, attempts, updated_at FROM attachment_uploads
           ${where} ORDER BY updated_at, id`,
          where === "WHERE state = ?" ? [state] : [],
        );
        return rows.map(toUpload);
      },
      async set(id, state, error = null) {
        // `attempts` counts the times an upload started.
        const started = state === "uploading" ? 1 : 0;
        const now = new Date().toISOString();
        await db.execute(
          `INSERT INTO attachment_uploads (id, state, error, attempts, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET state = excluded.state, error = excluded.error,
             updated_at = excluded.updated_at, attempts = attempts + ?`,
          [
            id,
            state === "rejected" ? "failed" : state,
            state === "rejected" ? `${REJECTED_PREFIX}${error ?? ""}` : error,
            started,
            now,
            started,
          ],
        );
      },
      async remove(id) {
        await db.execute("DELETE FROM attachment_uploads WHERE id = ?", [id]);
      },
    },

    conflicts: {
      async list(workspaceId) {
        const rows = await db.getAll<Record<string, unknown>>(
          "SELECT id, workspace_id, kind, details, detected_at FROM doc_conflicts WHERE workspace_id = ? ORDER BY detected_at",
          [workspaceId],
        );
        return rows.map((r) => ({
          id: String(r.id),
          workspaceId: String(r.workspace_id),
          kind: String(r.kind),
          details: r.details === null ? null : (JSON.parse(r.details as string) as unknown),
          detectedAt: String(r.detected_at),
        }));
      },
      async set(c) {
        await db.execute(
          `INSERT OR REPLACE INTO doc_conflicts (id, workspace_id, kind, details, detected_at)
           VALUES (?, ?, ?, ?, ?)`,
          [
            c.id,
            c.workspaceId,
            c.kind,
            c.details === undefined ? null : JSON.stringify(c.details),
            c.detectedAt ?? new Date().toISOString(),
          ],
        );
      },
      async clear(id) {
        await db.execute("DELETE FROM doc_conflicts WHERE id = ?", [id]);
      },
    },

    workspaces: {
      async put({ id, name, slug = null }) {
        const now = new Date().toISOString();
        await db.writeTransaction(async (tx) => {
          const found = await tx.getOptional("SELECT id FROM workspaces WHERE id = ?", [id]);
          if (found) {
            await tx.execute(
              "UPDATE workspaces SET name = ?, slug = ?, updated_at = ? WHERE id = ?",
              [name, slug, now, id],
            );
          } else {
            await tx.execute(
              "INSERT INTO workspaces (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
              [id, name, slug, now, now],
            );
          }
        });
      },
    },

    layouts: {
      async load(id) {
        const row = await db.getOptional<{ state: string }>(
          "SELECT state FROM device_layouts WHERE id = ?",
          [id],
        );
        return row ? (JSON.parse(row.state) as unknown) : null;
      },
      async save(id, state) {
        await db.execute(
          "INSERT OR REPLACE INTO device_layouts (id, state, updated_at) VALUES (?, ?, ?)",
          [id, JSON.stringify(state), new Date().toISOString()],
        );
      },
      async remove(id) {
        await db.execute("DELETE FROM device_layouts WHERE id = ?", [id]);
      },
    },

    maintenance,

    indexPlainText(textOf) {
      indexing ??= maintenance
        .then(() =>
          indexPlainText(db, {
            textOf,
            isStopped: () => stopped,
            onPause: (stop) => (stopPause = stop),
          }),
        )
        // The disk is full: the next open goes on.
        .catch(() => 0);
      return indexing;
    },

    close() {
      closing ??= (async () => {
        stopped = true;
        if (maintenanceTimer) {
          clearTimeout(maintenanceTimer);
          maintenanceTimer = null;
          skipMaintenance();
        }
        await maintenance;
        stopPause();
        await indexing;
        changes.close();
        status.close();
        await db.close();
      })();
      return closing;
    },
  };
  return store;
}
