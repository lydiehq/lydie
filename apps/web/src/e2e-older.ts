// End-to-end builds only (`?older=<version>` in main.tsx): makes the database of this browser's
// workspace say that another version of Lydie wrote it, then opens the app.
// `e2e/storage.e2e.ts` checks what the app does with it.
import { openWebStore } from "@lydie/store/web";

import { existingLocalWorkspace, folderIndexName } from "./early.ts";

export async function leaveDatabaseAt(version: number): Promise<void> {
  const dbFilename = folderIndexName(existingLocalWorkspace()!.id);
  const store = await openWebStore({ dbFilename });
  // What version 12 added, and the first release (version 10) did not have. Not IF EXISTS: an
  // upgrade that did not make it again fails here the next time.
  if (version < 12) await store.db.execute("DROP TABLE document_versions");
  await store.db.execute("UPDATE lydie_meta SET value = ? WHERE key = 'schema_version'", [
    String(version),
  ]);
  await store.close();
  localStorage.setItem(`lydie:schema-version:${dbFilename}`, String(version));
}
