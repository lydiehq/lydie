// A device's disk: SQLite with PowerSync's own extension, in memory, one connection that everything
// takes turns on, as in the web app. Each statement is answered a little later, as any driver's, and
// can be made to fail. What was committed is there after a kill; what was not is gone.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { createSchema } from "@lydie/store";
import { DBAdapter, LockContext, queryResultFromMapped } from "@powersync/common";
import type { QueryResult, RawQueryResult } from "@powersync/common";
import {
  AbstractRemote,
  AbstractStreamingSyncImplementation,
  BasePowerSyncDatabase,
  LockType,
  Mutex,
} from "@powersync/shared-internals";
import Sqlite from "better-sqlite3";

import type { Process, World } from "./world.ts";

type Row = Record<string, unknown>;

// What is used of better-sqlite3 here, which ships no types.
type Statement = {
  reader: boolean;
  all(...values: unknown[]): unknown[];
  get(...values: unknown[]): unknown;
  run(...values: unknown[]): { changes: number; lastInsertRowid: number | bigint };
};
type Database = {
  inTransaction: boolean;
  prepare(sql: string): Statement;
  exec(sql: string): void;
  pragma(sql: string): void;
  loadExtension(path: string, entryPoint: string): void;
  function(name: string, options: object, run: (...args: unknown[]) => unknown): void;
  serialize(): Buffer;
  close(): void;
};
const Database = Sqlite as unknown as new (file: string | Buffer) => Database;

const EXTENSIONS: Record<string, string> = {
  "darwin arm64": "libpowersync_aarch64.macos.dylib",
  "darwin x64": "libpowersync_x64.macos.dylib",
  "linux arm64": "libpowersync_aarch64.linux.so",
  "linux x64": "libpowersync_x64.linux.so",
  "win32 x64": "powersync_x64.dll",
};
function extensionPath(): string {
  const name = EXTENSIONS[`${process.platform} ${process.arch}`];
  for (let dir = import.meta.dir; name && dir !== "/"; dir = join(dir, "..")) {
    const path = join(dir, "node_modules/@powersync/node/lib", name);
    if (existsSync(path)) return path;
  }
  throw new Error(`No PowerSync extension for ${process.platform} ${process.arch}`);
}
let extension: string | null = null;

const WRITES = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|SELECT powersync_control|COMMIT)/i;

export class DiskFull extends Error {
  readonly code = "SQLITE_FULL";
  constructor() {
    super("database or disk is full");
  }
}

// One database file. It outlives the processes that open it.
export class DiskFile {
  private bytes: Buffer | null = null;
  private open: Database | null = null;
  // Transactions that will fail from now on, at their first write.
  failing = 0;
  // When it last refused a write.
  refusedAt = -Infinity;
  // Milliseconds added to every answer.
  slow = 0;
  statements = 0;
  // The operations that were committed to the log of what is to be sent.
  readonly logged = new Set<string>();

  constructor(
    private readonly world: World,
    readonly name: string,
  ) {}

  get exists(): boolean {
    return this.bytes !== null || this.open !== null;
  }

  connect(): Connection {
    this.crash();
    const db = this.bytes ? new Database(this.bytes) : new Database(":memory:");
    extension ??= extensionPath();
    db.loadExtension(extension, "sqlite3_powersync_init");
    const { world } = this;
    // PowerSync's core reads the time and makes its client's id with these.
    db.function("unixepoch", { varargs: true, deterministic: false }, (...args: unknown[]) => {
      if (args.length === 0) return Math.floor(Date.now() / 1000);
      if (args[0] === "subsec") return Date.now() / 1000;
      return Math.floor(Date.parse(`${String(args[0]).replace(" ", "T")}Z`) / 1000);
    });
    db.function("uuid", { deterministic: false }, () => crypto.randomUUID());
    db.pragma("recursive_triggers = 1");
    db.prepare("SELECT powersync_update_hooks('install')").get();
    this.open = db;
    return new Connection(world, this, db);
  }

  // The process is gone: what it had not committed never happened.
  crash(): void {
    const db = this.open;
    if (!db) return;
    if (db.inTransaction) db.exec("ROLLBACK");
    this.bytes = db.serialize();
    db.close();
    this.open = null;
  }
  // The file is deleted.
  remove(): void {
    this.crash();
    this.bytes = null;
    this.logged.clear();
  }
  // Reads the file from outside, whoever has it open.
  read(sql: string, ...parameters: unknown[]): Row[] {
    if (this.open) return this.open.prepare(sql).all(...parameters) as Row[];
    if (!this.bytes) return [];
    const db = new Database(this.bytes);
    try {
      return db.prepare(sql).all(...parameters) as Row[];
    } finally {
      db.close();
    }
  }
}

class Connection extends LockContext {
  private readonly prepared = new Map<string, Statement>();
  private readonly owner: Process | null;
  // Set for the transaction that is to fail.
  isFailing = false;
  private logging: string[] = [];

  constructor(
    private readonly world: World,
    private readonly file: DiskFile,
    private readonly db: Database,
  ) {
    super();
    this.owner = world.owner;
  }

  private answer<T>(sql: string, run: () => T): Promise<T> {
    const { world, file, owner } = this;
    file.statements++;
    world.did("write", sql, owner);
    return new Promise<T>((resolve, reject) => {
      const random = world.random(`disk ${owner?.name ?? ""}`);
      const ms = file.slow + (random.chance(0.02) ? random.between(5, 60) : random.between(0, 0.4));
      world.schedule(ms, () => {
        try {
          resolve(run());
        } catch (error) {
          if (world.isLogging) world.note(`${owner?.name} SQL failed: ${(error as Error).message}`);
          reject(error as Error);
        }
      });
    });
  }

  private run(sql: string, parameters: unknown[] = []) {
    if (this.isFailing && WRITES.test(sql)) {
      this.file.refusedAt = this.world.now;
      throw new DiskFull();
    }
    let statement = this.prepared.get(sql);
    if (!statement) this.prepared.set(sql, (statement = this.db.prepare(sql)));
    const values = parameters.map((value) =>
      typeof value === "boolean"
        ? Number(value)
        : value instanceof ArrayBuffer
          ? Buffer.from(value)
          : value instanceof Uint8Array
            ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            : (value ?? null),
    );
    if (statement.reader) return { rows: statement.all(...values) as Row[], changes: 0, lastId: 0 };
    const { changes, lastInsertRowid } = statement.run(...values);
    if (/^\s*INSERT INTO operation_log\b/i.test(sql)) this.logging.push(String(values[0]));
    if (!this.db.inTransaction) {
      if (!/^\s*ROLLBACK/i.test(sql)) for (const id of this.logging) this.file.logged.add(id);
      this.logging = [];
    }
    return { rows: [], changes, lastId: Number(lastInsertRowid) };
  }

  override execute<T>(sql: string, parameters?: unknown[]): Promise<QueryResult<T>> {
    return this.answer(sql, () => {
      const { rows, changes, lastId } = this.run(sql, parameters);
      return queryResultFromMapped(
        { rowsAffected: changes, insertId: lastId },
        rows as T[],
      ) as QueryResult<T>;
    });
  }
  async executeRaw(sql: string, parameters?: unknown[]): Promise<RawQueryResult> {
    const { array, rowsAffected, insertId } = await this.execute<Row>(sql, parameters);
    const columnNames = Object.keys(array[0] ?? {});
    return {
      rowsAffected,
      insertId,
      columnNames,
      rawRows: array.map((row) => columnNames.map((name) => row[name])),
    } as RawQueryResult;
  }
  changedTables(): string[] {
    const row = this.db.prepare("SELECT powersync_update_hooks('get') AS tables").get();
    return JSON.parse((row as { tables: string }).tables) as string[];
  }
}

class DiskAdapter extends DBAdapter {
  private readonly connection: Connection;
  private readonly turn = new Mutex();
  constructor(private readonly file: DiskFile) {
    super();
    this.connection = file.connect();
  }
  get name() {
    return this.file.name;
  }
  readLock<T>(run: (db: LockContext) => Promise<T>): Promise<T> {
    return this.turn.runExclusive(() => run(this.connection));
  }
  writeLock<T>(run: (db: LockContext) => Promise<T>): Promise<T> {
    return this.turn.runExclusive(async () => {
      if (this.file.failing > 0) {
        this.file.failing--;
        this.connection.isFailing = true;
      }
      try {
        return await run(this.connection);
      } finally {
        this.connection.isFailing = false;
        const tables = this.connection.changedTables();
        if (tables.length > 0) this.iterateListeners((l) => l.tablesUpdated?.({ tables }));
      }
    });
  }
  async refreshSchema() {}
  async close() {
    await this.turn.runExclusive(async () => this.file.crash());
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

class SimulatedRemote extends AbstractRemote {
  constructor(
    connector: ConstructorParameters<typeof AbstractRemote>[0],
    logger: ConstructorParameters<typeof AbstractRemote>[1],
    private readonly send: Fetch,
  ) {
    super(connector, logger);
  }
  protected override fetch({ resource, request }: { resource: string; request: RequestInit }) {
    return this.send(resource, request);
  }
  protected override loadWebSocketSupport(): never {
    throw new Error("The download stream is HTTP here");
  }
}

class SimulatedSync extends AbstractStreamingSyncImplementation {
  private readonly locks = new Map(
    [LockType.CRUD, LockType.SYNC].map((type) => [type, new Mutex()] as const),
  );
  override obtainLock<T>(options: {
    type: LockType;
    callback: () => Promise<T>;
    signal?: AbortSignal;
  }) {
    return this.locks
      .get(options.type)!
      .runExclusive(options.callback, options.signal) as Promise<T>;
  }
}

type SyncArguments = Parameters<BasePowerSyncDatabase["generateSyncStreamImplementation"]>;

// PowerSync's client itself, over that disk and the simulated network.
export class SimulatedDatabase extends BasePowerSyncDatabase {
  constructor(file: DiskFile, send: Fetch) {
    const options = { schema: createSchema("synced"), file, send, logger: { log: () => {} } };
    super(options as never);
  }
  private get given() {
    return this.options as unknown as { file: DiskFile; send: Fetch };
  }
  protected async _initialize() {}
  protected openDBAdapter() {
    return new DiskAdapter(this.given.file);
  }
  protected override generateSyncStreamImplementation(...[connector, options]: SyncArguments) {
    return new SimulatedSync({
      ...this.commonSyncOptions(connector, options),
      remote: new SimulatedRemote(connector as never, this.logger, this.given.send),
    } as never);
  }
}
