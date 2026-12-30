import { createSchema, createStore, SCHEMA_VERSION, StoreVersionError } from "@lydie/store";

import { HostDatabase, readSchemaVersion } from "./database.ts";
import type { Heard } from "./database.ts";

export async function openStore(
  path: string,
  mode: "local" | "synced",
  { heard, ...options }: Parameters<typeof createStore>[1] & { heard?: Heard } = {},
) {
  const found = await readSchemaVersion(path);
  if (found > SCHEMA_VERSION) throw new StoreVersionError(found, SCHEMA_VERSION);
  const db = new HostDatabase(path, createSchema(mode), heard);
  try {
    return await createStore(db, options);
  } catch (error) {
    await db.close().catch(() => {});
    throw error;
  }
}
