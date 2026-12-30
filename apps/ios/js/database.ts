// PowerSync's database over the host's SQLite: what its React Native package is over op-sqlite. The
// schema, the watching, the upload queue and the sync client are PowerSync's own, unchanged.
import type { DBLockOptions, QueryResult, RawQueryResult, Schema } from "@powersync/common";
import { DBAdapter, LockContext, queryResultFromMapped } from "@powersync/common";
import {
  AbstractRemote,
  AbstractStreamingSyncImplementation,
  BasePowerSyncDatabase,
  LockType,
  Mutex,
  Semaphore,
} from "@powersync/shared-internals";
import type { WebSocketSupport } from "@powersync/shared-internals/websockets";

import { ask, host } from "./host.ts";
import type { SqlAnswer, SqlValue } from "./host.ts";

// Not exported by name.
type InternalConnector = Parameters<BasePowerSyncDatabase["generateSyncStreamImplementation"]>[0];

const READERS = 3;
// As the React Native package sets them.
const BUSY_TIMEOUT = "PRAGMA busy_timeout = 30000";
const EVERY = [BUSY_TIMEOUT, "PRAGMA cache_size = -51200", "PRAGMA temp_store = 2"];
const WRITER = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA journal_size_limit = 6291456",
  "PRAGMA synchronous = NORMAL",
  "SELECT powersync_update_hooks('install')",
];

// For the measures (packages/host/test/speed): each statement, with the milliseconds until its answer.
export type Heard = (statement: {
  sql: string;
  parameters: readonly unknown[];
  writes: boolean;
  rows: number;
  ms: number;
}) => void;

class Connection extends LockContext {
  constructor(
    readonly id: number,
    private readonly writes: boolean,
    private readonly heard?: Heard,
  ) {
    super();
  }
  static async open(path: string, readOnly: boolean, heard?: Heard) {
    const id = await ask<number>((call) => host.sqlOpen(call, path, readOnly));
    return new Connection(id, !readOnly, heard);
  }
  private async run(sql: string, parameters: unknown[] = []) {
    const { heard, writes } = this;
    const start = heard ? performance.now() : 0;
    const answer = await ask<SqlAnswer>((call) =>
      host.sqlRun(call, this.id, sql, parameters as SqlValue[]),
    );
    heard?.({ sql, parameters, writes, rows: answer.rows.length, ms: performance.now() - start });
    return answer;
  }
  override async execute<T>(sql: string, parameters?: unknown[]): Promise<QueryResult<T>> {
    const { rows, changes, lastId } = await this.run(sql, parameters);
    return queryResultFromMapped(
      { rowsAffected: changes, insertId: lastId },
      rows as T[],
    ) as QueryResult<T>;
  }
  async executeRaw(sql: string, parameters?: unknown[]): Promise<RawQueryResult> {
    const { rows, changes, lastId } = await this.run(sql, parameters);
    const columnNames = Object.keys(rows[0] ?? {});
    return {
      rowsAffected: changes,
      insertId: lastId,
      columnNames,
      rawRows: rows.map((row) => columnNames.map((name) => row[name])),
    } as RawQueryResult;
  }
  override async executeBatch(sql: string, sets: unknown[][] = []): Promise<QueryResult<never>> {
    const { changes } = await ask<SqlAnswer>((call) =>
      host.sqlBatch(call, this.id, sql, sets as SqlValue[][]),
    );
    return queryResultFromMapped({ rowsAffected: changes }, []) as QueryResult<never>;
  }
  close = () => ask<void>((call) => host.sqlClose(call, this.id));
}

const isMissing = async (path: string) =>
  (await ask<string>((call) => host.native(call, "file.exists", JSON.stringify({ path })))) ===
  "false";

// The schema version a database file records, read without PowerSync: it would first apply this version's
// schema, which drops local tables it does not know. 0 for a new file or one from before versions; a file
// that cannot be read says nothing about its version, so that is an error.
export async function readSchemaVersion(path: string): Promise<number> {
  let connection: Connection;
  try {
    connection = await Connection.open(path, true);
  } catch (error) {
    if (await isMissing(path)) return 0;
    throw error;
  }
  try {
    // Another connection may still be recovering the log.
    await connection.execute(BUSY_TIMEOUT);
    const { rows } = await ask<SqlAnswer>((call) =>
      host.sqlRun(
        call,
        connection.id,
        "SELECT value FROM lydie_meta WHERE key = 'schema_version'",
        [],
      ),
    );
    return Number(rows[0]?.value ?? 0);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("no such table: lydie_meta")) return 0;
    throw error;
  } finally {
    await connection.close();
  }
}

export class HostAdapter extends DBAdapter {
  private readonly pools: Promise<{
    writer: Semaphore<Connection>;
    readers: Semaphore<Connection>;
  }>;
  constructor(
    readonly name: string,
    private readonly heard?: Heard,
  ) {
    super();
    this.pools = this.open();
    this.pools.catch(() => {});
  }
  private async open() {
    const writer = await Connection.open(this.name, false, this.heard);
    for (const sql of [...EVERY, ...WRITER]) await writer.execute(sql);
    const readers = await Promise.all(
      Array.from({ length: READERS }, async () => {
        const reader = await Connection.open(this.name, true, this.heard);
        for (const sql of EVERY) await reader.execute(sql);
        return reader;
      }),
    );
    return { writer: new Semaphore([writer]), readers: new Semaphore(readers) };
  }
  async readLock<T>(run: (db: LockContext) => Promise<T>, _options?: DBLockOptions): Promise<T> {
    const { item, release } = await (await this.pools).readers.requestOne();
    try {
      return await run(item);
    } finally {
      release();
    }
  }
  async writeLock<T>(run: (db: LockContext) => Promise<T>, _options?: DBLockOptions): Promise<T> {
    const { item, release } = await (await this.pools).writer.requestOne();
    try {
      return await run(item);
    } finally {
      try {
        const { tables } = await item.get<{ tables: string }>(
          "SELECT powersync_update_hooks('get') AS tables",
        );
        this.tell(JSON.parse(tables) as string[]);
      } finally {
        release();
      }
    }
  }
  private tell(tables: string[]) {
    if (tables.length === 0) return;
    this.iterateListeners((listener) => {
      try {
        listener.tablesUpdated?.({ tables });
      } catch (error) {
        // What was written is stored: its writer must not hear that it failed.
        console.error("A listener for changed tables failed", error);
      }
    });
  }
  async refreshSchema() {
    const { items, release } = await (await this.pools).readers.requestAll();
    try {
      for (const reader of items) await reader.execute("PRAGMA table_info('sqlite_master')");
    } finally {
      release();
    }
  }
  async close() {
    const { writer, readers } = await this.pools;
    const { items } = await readers.requestAll();
    const { item } = await writer.requestOne();
    for (const connection of [...items, item]) await connection.close();
  }
}

class HostRemote extends AbstractRemote {
  async fetch({ resource, request }: { resource: string; request: RequestInit }) {
    return fetch(resource, request);
  }
  // Sync is over HTTP, PowerSync's default: its other way is a tenth of the script.
  loadWebSocketSupport(): Promise<WebSocketSupport> {
    return Promise.reject(new Error("This app syncs over HTTP"));
  }
}

class HostSync extends AbstractStreamingSyncImplementation {
  private readonly locks = new Map(
    [LockType.CRUD, LockType.SYNC].map((type) => [type, new Mutex()] as const),
  );
  obtainLock<T>(options: { type: LockType; callback: () => Promise<T>; signal?: AbortSignal }) {
    return this.locks
      .get(options.type)!
      .runExclusive(() => options.callback(), options.signal) as Promise<T>;
  }
}

export class HostDatabase extends BasePowerSyncDatabase {
  constructor(path: string, schema: Schema, heard?: Heard) {
    super({ schema, database: { opened: new HostAdapter(path, heard) } } as never);
  }
  override get sdkName() {
    return "lydie/ios";
  }
  protected async _initialize() {}
  protected openDBAdapter() {
    return (this.options as unknown as { database: { opened: DBAdapter } }).database.opened;
  }
  protected generateSyncStreamImplementation(connector: InternalConnector, options: never) {
    return new HostSync({
      ...this.commonSyncOptions(connector, options),
      remote: new HostRemote(connector as never, this.logger),
    } as never);
  }
}
