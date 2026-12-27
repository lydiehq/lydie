// Photos added to hosted pages on this phone. As in the web app, the attachment is made here at once
// and sync's upload queue sends the bytes when it can; until then they show from this phone.
import { queries } from "@lydie/store";
import type { SyncStatus } from "@lydie/sync";

import type { ImageAnswer, ImageRequest } from "./hosted-images";
import { createPhotoStore, findAttachment } from "./local-images";
import type { ImageFiles, PhotoStore } from "./local-images";
import type { LocalWorkspace } from "./local-workspace";

export type HostedPhotos = PhotoStore & {
  // From this phone while its file is here, else from `remote`.
  resolve(
    request: ImageRequest,
    remote: (request: ImageRequest) => Promise<ImageAnswer>,
  ): Promise<ImageAnswer>;
  close(): void;
};

export type AccountFiles = ImageFiles & Required<Pick<ImageFiles, "list">>;

// `files` must also be the `blob` the workspace's sync was made with, which uploads from it.
export function createHostedPhotos(workspace: LocalWorkspace, files: AccountFiles): HostedPhotos {
  const { store, workspaceId } = workspace;
  const photos = createPhotoStore(workspace, files);
  const listeners = new Set<(filename: string) => void>();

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

  const refused = async () => (await store.uploads.list({ state: "rejected" })).map(({ id }) => id);
  const told = new Set<string>();
  // Before the first photo is added: its bytes are stored before its row.
  const ready = Promise.all([
    removeSent(),
    refused().then((ids) => {
      for (const id of ids) told.add(id);
    }),
  ]).catch((error: unknown) => console.warn("Photos already sent", error));

  const off = store.status.subscribe(() => {
    if (listeners.size === 0) return;
    ready
      .then(refused)
      .then(async (ids) => {
        const fresh = ids.filter((id) => !told.has(id));
        if (fresh.length === 0) return;
        for (const id of fresh) told.add(id);
        const all = await store.query(queries.attachments(workspaceId, { includeDeleted: true }));
        for (const { id, filename } of all)
          if (fresh.includes(id)) for (const listener of [...listeners]) listener(filename);
      })
      .catch((error: unknown) => console.warn("Refused uploads", error));
  });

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
    onRefused(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      off();
      listeners.clear();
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
