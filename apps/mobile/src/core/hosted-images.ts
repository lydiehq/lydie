// Where an image in a hosted page loads from. The native view asks with what the page says; a URL is
// signed, needs no headers, and ends (an attachment's after an hour).
import { attachmentForPage, attachmentIdIn, isUuid } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { createAttachmentSync, createImageProxy, isApiError } from "@lydie/sync";
import type { ApiClient, BlobPort } from "@lydie/sync";

export type ImageAnswer =
  | { kind: "url"; url: string }
  // Nothing to show: no such file, or an address that is no image's.
  | { kind: "missing" }
  // Offline, or the file is still on its way up: ask again later.
  | { kind: "later" };

export type ImageRequest = {
  documentId: string;
  // An image's `src` or an embed's target: `attachment:<id>`, a file's name, or an address.
  src: string;
  // The last URL for it did not load: make a new one instead of the one kept.
  fresh?: boolean;
};

// Only URLs are asked for here; no bytes are kept on the phone.
const NO_BYTES: BlobPort = {
  get: async () => null,
  put: async () => {},
  delete: async () => {},
};

export function createImageResolver(options: {
  api: ApiClient;
  store: Store;
  workspaceId: string;
}): (request: ImageRequest) => Promise<ImageAnswer> {
  const { api, store, workspaceId } = options;
  // Each keeps the URLs it made until shortly before they end.
  const make = () => ({
    attachments: createAttachmentSync({ api, store, blob: NO_BYTES }),
    remote: createImageProxy(api, workspaceId),
  });
  let made = make();

  async function attachmentOf(documentId: string, src: string): Promise<string | null> {
    if (isUuid(src as unknown)) return src;
    const id = attachmentIdIn(src);
    if (id) return id;
    const name = src.split("/").pop()!.toLowerCase();
    const all = await store.query(queries.attachments(workspaceId));
    const named = all.filter((attachment) => attachment.filename.toLowerCase() === name);
    return attachmentForPage(named, documentId)?.id ?? null;
  }

  return async ({ documentId, src, fresh }) => {
    if (fresh) made = make();
    const { attachments, remote } = made;
    const text = src.trim();
    if (/^data:image\//i.test(text)) return { kind: "url", url: text };
    const isAddress = /^(?:https?:)?\/\//i.test(text);
    if (isAddress && !attachmentIdIn(text)) {
      const url = await remote(text.startsWith("//") ? `https:${text}` : text);
      return url ? { kind: "url", url } : { kind: "later" };
    }
    if (!isAddress && /^(?!attachment:)[a-z][a-z\d+.-]*:/i.test(text)) return { kind: "missing" };
    const id = await attachmentOf(documentId, text);
    if (!id) return { kind: "missing" };
    try {
      return { kind: "url", url: await attachments.downloadUrl(id) };
    } catch (error) {
      return isApiError(error) && error.kind === "client" ? { kind: "missing" } : { kind: "later" };
    }
  };
}
