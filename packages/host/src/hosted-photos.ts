// Photos added to hosted pages on this phone. As in the web app, the attachment is made here at once
// and sync's upload queue sends the bytes when it can; until then they show from this phone.
import { queries } from "@lydie/store";
import { createObservable } from "@lydie/sync";
import type { Observable, SyncStatus } from "@lydie/sync";

import type { ImageAnswer, ImageRequest } from "./hosted-images.ts";
import { createPhotoStore, findAttachment } from "./local-images.ts";
import type { ImageFiles, PhotoStore } from "./local-images.ts";
import type { LocalWorkspace } from "./local-workspace.ts";

export type HostedPhotos = PhotoStore & {
  // From this phone while its file is here, else from `remote`.
  resolve(
    request: ImageRequest,
    remote: (request: ImageRequest) => Promise<ImageAnswer>,
  ): Promise<ImageAnswer>;
  // Files the server would not take, oldest first: they show on this phone alone.
  refused: Observable<readonly RefusedPhoto[]>;
  // Sends a refused one again.
  retry(id: string): Promise<void>;
  close(): void;
};

export type RefusedPhoto = {
  id: string;
  documentId: string | null;
  filename: string;
  reason: string;
};

// The queue keeps the API client's message, which names the request first.
const reasonIn = (error: string | null) =>
  (error ?? "").replace(/^[A-Z]+ \S+ -> \d+: /, "") || "The server did not take it";

export type AccountFiles = ImageFiles & Required<Pick<ImageFiles, "list">>;

// `files` must also be the `blob` the workspace's sync was made with, which uploads from it.
export function createHostedPhotos(workspace: LocalWorkspace, files: AccountFiles): HostedPhotos {
  const { store, workspaceId } = workspace;
  const photos = createPhotoStore(workspace, files);
  const refused = createObservable<readonly RefusedPhoto[]>([]);
  let closed = false;

  // The database has every workspace of the account, and so has the folder.
  async function removeSent() {
    const unsent = (await store.uploads.list()).filter(({ state }) => state !== "uploaded");
    const needed = new Set<string>();
    await store.ports.db.read(async (tx) => {
      for (const { id } of unsent) {
        const attachment = await tx.attachments?.get(id);
        if (attachment) needed.add(attachment.sha256);
      }
    });
    for (const { key } of await files.list()) if (!needed.has(key)) await files.delete(key);
  }

  let reading = 0;
  async function readRefused() {
    const mine = ++reading;
    const uploads = await store.uploads.list({ state: "rejected" });
    const known = new Map(
      uploads.length > 0
        ? (await store.query(queries.attachments(workspaceId))).map((row) => [row.id, row])
        : [],
    );
    if (closed || mine !== reading) return;
    if (uploads.length === 0 && refused.get().length === 0) return;
    refused.set(
      uploads.flatMap(({ id, error }) => {
        const row = known.get(id);
        return row
          ? [{ id, documentId: row.documentId, filename: row.filename, reason: reasonIn(error) }]
          : [];
      }),
    );
  }
  const refresh = () =>
    void readRefused().catch((error: unknown) => console.warn("Refused uploads", error));

  // Before the first photo is added: its bytes are stored before its row.
  const ready = removeSent().catch((error: unknown) => console.warn("Photos already sent", error));
  // Not sync's status: its counts are the same again when a file was refused at once.
  const off = store.db.onChange(
    { onChange: refresh },
    { tables: ["attachment_uploads"], throttleMs: 100 },
  );
  refresh();

  return {
    async add(image) {
      await ready;
      return photos.add(image);
    },
    remove: photos.remove,
    async resolve(request, remote) {
      const src = request.src.trim();
      if (/^(?:https?:)?\/\/|^data:/i.test(src)) return remote(request);
      const attachment = await findAttachment(workspace, request.documentId, src);
      if (attachment && (await files.has(attachment.sha256)))
        return { kind: "url", url: files.urlOf(attachment.sha256) };
      return remote(request);
    },
    refused,
    retry: (id) => store.uploads.set(id, "local"),
    close() {
      closed = true;
      off();
    },
  };
}

// The line over an open page while files are on their way, or null.
export function uploadLine(
  status: Pick<SyncStatus, "state" | "uploading" | "pendingUploads"> | null,
): string | null {
  if (!status || status.pendingUploads === 0) return null;
  const files = status.pendingUploads === 1 ? "1 file" : `${status.pendingUploads} files`;
  const sending = Object.values(status.uploading);
  if (sending.length > 0) {
    const total = sending.reduce((sum, file) => sum + file.total, 0);
    const loaded = sending.reduce((sum, file) => sum + file.loaded, 0);
    return `Uploading ${files}, ${total ? Math.floor((100 * loaded) / total) : 0}%`;
  }
  return status.state === "offline" || status.state === "auth-expired"
    ? `${files} kept on this phone until it can be sent`
    : null;
}
