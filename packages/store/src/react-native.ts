// React Native driver: SQLite through op-sqlite, on native threads (one write connection, several
// read connections, WAL). For Hermes; the app must build op-sqlite with FTS5 (`search_fts`).
import { open } from "@op-engineering/op-sqlite";
import { PowerSyncDatabase } from "@powersync/react-native";

import { assertOpenable } from "./migrations.ts";
import { createSchema } from "./schema.ts";
import type { StoreMode } from "./schema.ts";
import { createStore } from "./store.ts";
import type { CreateStoreOptions, Store } from "./store.ts";

export type NativeStoreOptions = CreateStoreOptions & {
  // Name of the database in the app's private database directory; use one per workspace.
  dbFilename: string;
  mode?: StoreMode;
};

// The schema version a database file records, read without PowerSync: opening a newer database
// with PowerSync would first apply this version's schema, which drops local-only tables it does
// not know. 0 for a new or pre-versioning file.
function readSchemaVersion(dbFilename: string): number {
  let db: ReturnType<typeof open>;
  try {
    // Read-only: never creates the file.
    db = open({ name: dbFilename, readOnly: true });
  } catch {
    return 0;
  }
  try {
    const { rows } = db.executeSync("SELECT value FROM lydie_meta WHERE key = 'schema_version'");
    return Number(rows[0]?.value ?? 0);
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

export async function openNativeStore(options: NativeStoreOptions): Promise<Store> {
  assertOpenable(readSchemaVersion(options.dbFilename));
  const db = new PowerSyncDatabase({
    schema: createSchema(options.mode ?? "local"),
    database: { dbFilename: options.dbFilename },
  });
  try {
    return await createStore(db, options);
  } catch (error) {
    await db.close().catch(() => {});
    throw error;
  }
}
