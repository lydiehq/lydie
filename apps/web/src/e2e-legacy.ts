// End-to-end builds only (`?legacy` in main.tsx): writes this browser's workspace as it was before
// workspaces were folders, a database with the runtime over it, then opens the app, which moves it
// into its folder. `e2e/local-folder.e2e.ts` checks the move.
import { handledOperations, markdownExtract } from "@lydie/app/backend";
import type { Operations } from "@lydie/contract";
import { addAttachment, createRuntime, createSnapshotVersions, uuid } from "@lydie/runtime";
import { openWebStore } from "@lydie/store/web";

import { createBrowserBlob } from "./compose-browser.ts";
import { FIRST_DB, WORKSPACE_KEY } from "./early.ts";

export async function writeLegacyWorkspace(): Promise<void> {
  const workspaceId = uuid();
  const store = await openWebStore({ dbFilename: FIRST_DB });
  const blob = await createBrowserBlob();
  const runtime = createRuntime<Operations>({
    ...store.ports,
    registry: handledOperations(),
    blob,
    versions: createSnapshotVersions(store.versions, { windowMs: 0 }),
    extract: markdownExtract,
    actor: { type: "user", id: "local" },
  });
  const ops = runtime.ops;
  const note = await ops.doc.create({
    workspaceId,
    title: "Legacy note",
    markdown: "Written before folders.\n",
  });
  await ops.doc.updateBody({ id: note.id, markdown: "Written before folders, then edited.\n" });
  await ops.doc.create({
    workspaceId,
    parentId: note.id,
    title: "Legacy child",
    markdown: "A child.\n",
  });
  const gone = await ops.doc.create({ workspaceId, title: "Legacy trash", markdown: "bin\n" });
  await ops.doc.delete({ id: gone.id });
  await ops.thread.create({ documentId: note.id, body: "A legacy note", quote: "edited" });
  await addAttachment(runtime, blob, {
    workspaceId,
    documentId: note.id,
    filename: "legacy.txt",
    contentType: "text/plain",
    data: new TextEncoder().encode("LEGACY BYTES"),
  });
  // `?legacy=<n>`: that many more notes, for timing the move.
  const more = Number(new URLSearchParams(window.location.search).get("legacy") || 0);
  for (let i = 0; i < more; i++) {
    await ops.doc.create({
      workspaceId,
      title: `Note ${i}`,
      markdown: `Note ${i}\n\n- [[Legacy note]]\n`,
    });
  }
  await store.close();
  localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ id: workspaceId, name: "My notes" }));
}
