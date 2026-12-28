// The store over SQLite in this process, set up as the iPhone app sets it up (apps/ios/js/database.ts): one
// writer, three readers, no worker thread. What it spends is then all on this thread, and can be measured.
import { Database } from "bun:sqlite";
import type { Statement as Prepared } from "bun:sqlite";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { DBAdapter, LockContext, queryResultFromMapped } from "@powersync/common";
import type { QueryResult, RawQueryResult } from "@powersync/common";
import { PowerSyncDatabase } from "@powersync/node";

import { createSchema, SYNCED_TABLES } from "../src/schema.ts";
import type { StoreMode } from "../src/schema.ts";
import { createStore } from "../src/store.ts";
import type { CreateStoreOptions, Store } from "../src/store.ts";

const READERS = 3;
const EVERY = ["PRAGMA cache_size = -51200", "PRAGMA temp_store = 2"];
const WRITER = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "SELECT powersync_update_hooks('install')",
];

const MAC_SQLITE = [
  "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
  "/usr/local/opt/sqlite/lib/libsqlite3.dylib",
];

let ready = false;
function prepareSqlite() {
  if (ready) return;
  ready = true;
  // Apple's SQLite, which Bun uses on macOS, loads no extensions.
  if (process.platform !== "darwin") return;
  const found = MAC_SQLITE.find((path) => existsSync(path));
  if (!found) throw new Error("SQLite with extensions is not installed: brew install sqlite");
  Database.setCustomSQLite(found);
}

function extensionPath(): string {
  const cpu = process.arch === "arm64" ? "aarch64" : "x64";
  const file =
    process.platform === "darwin"
      ? `libpowersync_${cpu}.macos.dylib`
      : `libpowersync_${cpu}.linux.so`;
  return fileURLToPath(new URL(file, import.meta.resolve("@powersync/node")));
}

export type Statement = {
  sql: string;
  parameters: readonly unknown[];
  writes: boolean;
  rows: number;
  // Of this thread's processor time.
  ms: number;
};
type Heard = (statement: Statement) => void;

class Connection extends LockContext {
  private readonly db: Database;
  // As the app keeps them; Bun itself keeps only twenty.
  private readonly prepared = new Map<string, Prepared>();
  constructor(
    path: string,
    private readonly writes: boolean,
    private readonly heard: Heard,
  ) {
    super();
    this.db = writes
      ? new Database(path, { create: true })
      : new Database(path, { readonly: true });
    this.db.loadExtension(extensionPath(), "sqlite3_powersync_init");
    for (const pragma of [...EVERY, ...(writes ? WRITER : [])]) this.db.query(pragma).all();
  }
  private run(sql: string, parameters: readonly unknown[] = []) {
    const before = process.threadCpuUsage();
    let statement = this.prepared.get(sql);
    // Bun leaves one of these unfinished, and its connection then reads the data of that moment for good.
    const isOnce = sql.startsWith("EXPLAIN");
    if (!statement) {
      statement = this.db.prepare(sql);
      if (!isOnce) this.prepared.set(sql, statement);
    }
    const values = parameters.map((value) =>
      value === undefined ? null : typeof value === "boolean" ? Number(value) : value,
    ) as (string | number | null)[];
    let rows: Record<string, unknown>[] = [];
    let changes = 0;
    let lastId = 0;
    if (statement.columnNames.length > 0) {
      rows = statement.all(...values) as Record<string, unknown>[];
    } else {
      const done = statement.run(...values);
      changes = done.changes;
      lastId = Number(done.lastInsertRowid);
    }
    if (isOnce) statement.finalize();
    const spent = process.threadCpuUsage(before);
    const ms = (spent.user + spent.system) / 1000;
    this.heard({ sql, parameters: values, writes: this.writes, rows: rows.length, ms });
    return { rows, changes, lastId };
  }
  override async execute<T>(sql: string, parameters?: unknown[]): Promise<QueryResult<T>> {
    const { rows, changes, lastId } = this.run(sql, parameters);
    return queryResultFromMapped(
      { rowsAffected: changes, insertId: lastId },
      rows as T[],
    ) as QueryResult<T>;
  }
  async executeRaw(sql: string, parameters?: unknown[]): Promise<RawQueryResult> {
    const { rows, changes, lastId } = this.run(sql, parameters);
    const columnNames = Object.keys(rows[0] ?? {});
    return {
      rowsAffected: changes,
      insertId: lastId,
      columnNames,
      rawRows: rows.map((row) => columnNames.map((name) => row[name])),
    } as RawQueryResult;
  }
  override async executeBatch(sql: string, sets: unknown[][] = []): Promise<QueryResult<never>> {
    let changes = 0;
    for (const parameters of sets) changes += this.run(sql, parameters).changes;
    return queryResultFromMapped({ rowsAffected: changes }, []) as QueryResult<never>;
  }
  close() {
    for (const statement of this.prepared.values()) statement.finalize();
    this.db.close();
  }
}

class Pool {
  private readonly free: Connection[];
  private readonly waiting: ((connection: Connection) => void)[] = [];
  constructor(readonly all: readonly Connection[]) {
    this.free = [...all];
  }
  async use<T>(run: (connection: Connection) => Promise<T>): Promise<T> {
    const connection =
      this.free.pop() ?? (await new Promise<Connection>((resolve) => this.waiting.push(resolve)));
    try {
      return await run(connection);
    } finally {
      const next = this.waiting.shift();
      if (next) next(connection);
      else this.free.push(connection);
    }
  }
}

class InProcessAdapter extends DBAdapter {
  private readonly writer: Pool;
  private readonly readers: Pool;
  constructor(
    readonly name: string,
    heard: Heard,
  ) {
    super();
    prepareSqlite();
    this.writer = new Pool([new Connection(name, true, heard)]);
    this.readers = new Pool(
      Array.from({ length: READERS }, () => new Connection(name, false, heard)),
    );
  }
  readLock<T>(run: (db: LockContext) => Promise<T>): Promise<T> {
    return this.readers.use(run);
  }
  writeLock<T>(run: (db: LockContext) => Promise<T>): Promise<T> {
    return this.writer.use(async (connection) => {
      try {
        return await run(connection);
      } finally {
        const { tables } = await connection.get<{ tables: string }>(
          "SELECT powersync_update_hooks('get') AS tables",
        );
        const changed = JSON.parse(tables) as string[];
        if (changed.length > 0)
          this.iterateListeners((listener) => listener.tablesUpdated?.({ tables: changed }));
      }
    });
  }
  // A reader that sees older data than was written would make every live query look cheap.
  async behind(): Promise<number> {
    const count = async (connection: Connection) =>
      (await connection.get<{ n: number }>("SELECT count(*) AS n FROM op_history")).n;
    const [writer] = this.writer.all;
    const written = await count(writer!);
    const read = await Promise.all(this.readers.all.map(count));
    return read.filter((n) => n !== written).length;
  }
  async refreshSchema() {
    for (const reader of this.readers.all)
      await reader.execute("PRAGMA table_info('sqlite_master')");
  }
  async close() {
    for (const { all } of [this.readers, this.writer]) for (const each of all) each.close();
  }
}

export async function openInProcessStore(
  path: string,
  options: CreateStoreOptions & { mode?: StoreMode; heard?: Heard } = {},
): Promise<Store> {
  const { mode = "local", heard = () => {}, ...rest } = options;
  const adapter = new InProcessAdapter(path, heard);
  const db = new PowerSyncDatabase({
    schema: createSchema(mode),
    opened: adapter,
  } as never);
  try {
    return await createStore(db, rest);
  } catch (error) {
    await db.close();
    throw error;
  }
}

export const readersBehind = (store: Store): Promise<number> =>
  (store.db as unknown as { database: InProcessAdapter }).database.behind();

export type PlanStep = { id: number; parent: number; detail: string };

export const planOf = (store: Store, { sql, parameters }: Pick<Statement, "sql" | "parameters">) =>
  store.db.getAll<PlanStep>(`EXPLAIN QUERY PLAN ${sql}`, [...parameters]);

// What the server says of pages that the runtime does not write on a device: whose they are, and who may see
// them. In the tables that sync writes, so that nothing is queued to be sent.
export async function placeInSpaces(
  store: Store,
  spaces: readonly {
    roots: readonly string[];
    teamspaceId: string | null;
    owner: string | null;
    scope: string;
  }[],
): Promise<void> {
  await store.db.writeTransaction(async (tx) => {
    for (const { roots, teamspaceId, owner, scope } of spaces)
      await tx.execute(
        `WITH RECURSIVE below(id) AS (
           SELECT value FROM json_each(?)
           UNION ALL
           SELECT d.id FROM below b JOIN documents d ON d.parent_id = b.id)
         UPDATE ps_data__documents SET data = json_set(data, '$.teamspace_id', ?, '$.private_owner_id', ?,
           '$.restricted', 0, '$.scope_id', ?)
         WHERE id IN (SELECT id FROM below)`,
        [JSON.stringify(roots), teamspaceId, owner, scope],
      );
  });
}

export async function insertSynced(
  store: Store,
  table: string,
  rows: readonly ({ id: string } & Record<string, unknown>)[],
): Promise<void> {
  await store.db.writeTransaction(async (tx) => {
    for (const { id, ...data } of rows)
      await tx.execute(`INSERT OR REPLACE INTO ps_data__${table} (id, data) VALUES (?, ?)`, [
        id,
        JSON.stringify(data),
      ]);
  });
}

// As after everything was sent.
export async function emptyQueues(store: Store): Promise<void> {
  await store.db.writeTransaction(async (tx) => {
    await tx.execute("DELETE FROM operation_log");
    await tx.execute("DELETE FROM ps_crud");
    // Says that changes wait to be sent, and until then PowerSync applies nothing new.
    await tx.execute("DELETE FROM ps_kv WHERE key = 'target_checkpoint_request_id'");
  });
  await store.db.writeLock((tx) => tx.execute("PRAGMA wal_checkpoint(TRUNCATE)"));
}

export const BUCKET = "everything[]";

// As after a first sync: PowerSync keeps what the server said of each row beside the row, and removes rows
// it was not told of.
export async function asSynced(store: Store): Promise<void> {
  await store.db.writeTransaction(async (tx) => {
    await tx.execute("DELETE FROM ps_oplog");
    await tx.execute("DELETE FROM ps_buckets");
    await tx.execute("INSERT INTO ps_buckets (id, name) VALUES (1, ?)", [BUCKET]);
    for (const table of SYNCED_TABLES)
      await tx.execute(
        `INSERT INTO ps_oplog (bucket, op_id, row_type, row_id, key, data, hash)
         SELECT 1, (SELECT coalesce(max(op_id), 0) FROM ps_oplog) + row_number() OVER (ORDER BY id),
                ?, id, ? || '/' || id || '/null', data, 0
         FROM ps_data__${table}`,
        [table, table],
      );
    await tx.execute(
      `UPDATE ps_buckets SET last_op = n, last_applied_op = n, count_at_last = n
       FROM (SELECT max(op_id) AS n FROM ps_oplog)`,
    );
    await tx.execute(
      "INSERT OR REPLACE INTO ps_sync_state (priority, last_synced_at) VALUES (2147483647, unixepoch())",
    );
  });
  await emptyQueues(store);
}

export const lastSyncedOp = async (store: Store): Promise<number> =>
  (
    await store.db.get<{ n: number }>("SELECT last_op AS n FROM ps_buckets WHERE name = ?", [
      BUCKET,
    ])
  ).n;
