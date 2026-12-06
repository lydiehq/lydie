import { attachmentRefusal, contentTypeOfFile } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";

type Uploader = Pick<AppApi, "backend" | "workspace" | "historyScope">;

// Names this window has given uploads, per workspace. An upload that starts while another is
// still storing may have read the attachment list before that one's rows were in it; without
// these both would take "image 2.png". A name stays once stored: the list has it from then on.
const given = new Map<string, Set<string>>();

const keyOf = (name: string) => name.normalize("NFC").toLowerCase();

// Adds files as attachments, each under a name no other attachment in the workspace has, trashed
// ones included so a restore cannot clash. Embeds find attachments by name, and every pasted
// screenshot or copied image is called "image.png". Returns the names stored and the files the
// workspace refuses.
export async function storeFiles(
  app: Uploader,
  files: readonly File[],
  documentId: string | null,
): Promise<{ filenames: string[]; skipped: string[] }> {
  const { workspaceId } = app.workspace;
  const hosted = app.workspace.mode === "synced";
  const accepted: { file: File; contentType: string }[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const contentType = contentTypeOfFile(file.name, file.type);
    if (attachmentRefusal({ name: file.name, contentType }, { hosted, importing: false })) {
      skipped.push(file.name);
    } else {
      accepted.push({ file, contentType });
    }
  }
  if (!accepted.length) return { filenames: [], skipped };

  const [{ uniqueFileName }, existing] = await Promise.all([
    import("@lydie/plugin-api/import"),
    app.backend.query("attachment.list", { workspaceId, includeDeleted: true }),
  ]);
  let mine = given.get(workspaceId);
  if (!mine) given.set(workspaceId, (mine = new Set()));
  const taken = new Set([...existing.map((a) => keyOf(a.filename)), ...mine]);
  const names = accepted.map(({ file }) => uniqueFileName(file.name, taken));
  for (const name of names) mine.add(keyOf(name));

  const filenames: string[] = [];
  try {
    for (const [i, { file, contentType }] of accepted.entries()) {
      const attachment = await app.backend.attachments.add(
        {
          workspaceId,
          documentId,
          filename: names[i]!,
          contentType,
          data: new Uint8Array(await file.arrayBuffer()),
        },
        { scope: app.historyScope() },
      );
      filenames.push(attachment.filename);
    }
  } finally {
    for (const name of names.slice(filenames.length)) mine.delete(keyOf(name));
  }
  return { filenames, skipped };
}
