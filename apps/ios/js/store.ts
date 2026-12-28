import { createSchema, createStore, SCHEMA_VERSION, StoreVersionError } from "@lydie/store";

import { HostDatabase, readSchemaVersion } from "./database.ts";

export async function openStore(path: string, mode: "local" | "synced") {
  const found = await readSchemaVersion(path);
  if (found > SCHEMA_VERSION) throw new StoreVersionError(found, SCHEMA_VERSION);
  const db = new HostDatabase(path, createSchema(mode));
  try {
    return await createStore(db);
  } catch (error) {
    await db.close().catch(() => {});
    throw error;
  }
}
