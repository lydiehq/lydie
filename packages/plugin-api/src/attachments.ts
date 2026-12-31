import { attachmentAt, attachmentNameKey, relativeFileOf } from "@lydie/contract";
import type { Attachment } from "@lydie/contract";
import { useEffect, useState } from "react";

import type { Backend } from "./backend.ts";
import { useBackend, useQuerySelect, useWorkspace } from "./react.tsx";

// The workspace's attachments by lowercased file name (newest first, as listed), built once per
// `attachment.list` result and shared, so a page with many images or covers looks each up rather
// than scanning the list once per image.
const byName = new WeakMap<readonly Attachment[], ReadonlyMap<string, Attachment[]>>();

function attachmentsByName(list: readonly Attachment[]): ReadonlyMap<string, Attachment[]> {
  let map = byName.get(list);
  if (!map) {
    const names = new Map<string, Attachment[]>();
    for (const attachment of list) {
      const name = attachmentNameKey(attachment.filename);
      const same = names.get(name);
      if (same) same.push(attachment);
      else names.set(name, [attachment]);
    }
    byName.set(list, (map = names));
  }
  return map;
}

const LOADING = Symbol("loading");

// The attachment a file name (or a path ending in one) refers to on page `documentId`, matched
// case-insensitively: that page's own file of the name before anyone else's
// (`attachmentForPage`). Renders only when that attachment changes, not on every upload.
// `filename` null: none asked.
export function useAttachmentNamed(
  filename: string | null,
  documentId: string | null = null,
): {
  attachment: Attachment | null;
  isLoading: boolean;
} {
  const workspace = useWorkspace();
  const name = filename ? attachmentNameKey(filename) : null;
  const found = useQuerySelect(
    "attachment.list",
    name ? { workspaceId: workspace.workspaceId } : null,
    (state) =>
      state.isLoading
        ? LOADING
        : name
          ? (attachmentAt(attachmentsByName(state.data).get(name) ?? [], filename!, documentId) ??
            null)
          : null,
  );
  return found === LOADING
    ? { attachment: null, isLoading: true }
    : { attachment: found, isLoading: false };
}

function revokeIfObjectUrl(url: string | null) {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

// Asks for an attachment's URL and hands it to `onUrl`; the returned function cancels. An object
// URL is revoked on cancel, also when it arrives after the cancel (nobody else will). The effect
// behind `useAttachmentUrl`, separate so it can be tested without a DOM.
export function loadAttachmentUrl(
  resolve: (attachmentId: string) => Promise<string | null>,
  attachmentId: string,
  onUrl: (url: string | null) => void,
): () => void {
  let live = true;
  let made: string | null = null;
  void resolve(attachmentId).then(
    (url) => {
      if (!live) return revokeIfObjectUrl(url);
      made = url;
      onUrl(url);
    },
    () => {
      if (live) onUrl(null);
    },
  );
  return () => {
    live = false;
    revokeIfObjectUrl(made);
  };
}

// The workspace's file that a page's image names by a relative path, or null when the address is
// elsewhere or no file is there. Asked again as files arrive: a folder's are found after it opens.
export function watchImageFile(
  backend: Backend,
  src: string,
  documentId: string | null,
  onFile: (attachmentId: string | null) => void,
): () => void {
  const path = relativeFileOf(src);
  const { workspaceId } = backend.info;
  if (!path || !workspaceId) {
    onFile(null);
    return () => {};
  }
  const live = backend.live("attachment.list", { workspaceId });
  let last: string | null | undefined;
  const look = () => {
    const state = live.getSnapshot();
    if (state.isLoading) return;
    const named = attachmentsByName(state.data).get(attachmentNameKey(path)) ?? [];
    const id = attachmentAt(named, path, documentId)?.id ?? null;
    if (id === last) return;
    last = id;
    onFile(id);
  };
  const stop = live.subscribe(look);
  look();
  return stop;
}

const isHttpUrl = (value: string) => /^https?:\/\//i.test(value);

type BytesSource = Pick<Backend["attachments"], "url" | "read">;

// An attachment's bytes: from this device when they are here, else downloaded from the server's
// signed link. Null when neither has them (bytes not uploaded yet, offline).
export async function loadAttachmentBytes(
  attachments: BytesSource,
  attachmentId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array | null> {
  const local = await attachments.read?.(attachmentId);
  if (local) return local;
  const url = await attachments.url(attachmentId);
  if (!url) return null;
  if (!isHttpUrl(url)) {
    // A backend without `read` hands out object URLs; nothing else can read them here.
    revokeIfObjectUrl(url);
    return null;
  }
  const response = await fetchImpl(url);
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

// The bytes of an attachment for a viewer that reads the file itself. `bytes` is undefined while
// they load and null when they cannot be had (not uploaded yet, offline); then they are asked for
// again when the browser is back online, or on `retry()` (a viewer's "Try again").
export function useAttachmentBytes(attachmentId: string | null): {
  bytes: Uint8Array | null | undefined;
  retry: () => void;
} {
  const backend = useBackend();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: Uint8Array | null } | null>(null);
  const key = attachmentId ? `${attachmentId}:${attempt}` : null;
  useEffect(() => {
    if (!attachmentId || !key) return;
    let live = true;
    loadAttachmentBytes(backend.attachments, attachmentId).then(
      (data) => live && setLoaded({ key, data }),
      () => live && setLoaded({ key, data: null }),
    );
    return () => {
      live = false;
    };
  }, [backend, attachmentId, key]);
  const failed = loaded?.key === key && loaded.data === null;
  useEffect(() => {
    if (!failed || typeof window === "undefined") return;
    const onOnline = () => setAttempt((n) => n + 1);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [failed]);
  const retry = () => setAttempt((n) => n + 1);
  if (!attachmentId) return { bytes: null, retry };
  // A retry keeps showing the failure until its own answer arrives, so the viewer does not flash.
  if (loaded?.key === key) return { bytes: loaded.data, retry };
  return { bytes: loaded?.key.startsWith(`${attachmentId}:`) ? loaded.data : undefined, retry };
}

// The URL of the attachment with this id (null while it loads or when its bytes are not on this
// device), for links and viewers; an image from content takes `useImageUrl`. The URL is for the
// current id only: a changed id shows null until its own URL arrives, and an object URL is
// revoked once it is no longer shown or the component unmounts.
export function useAttachmentUrl(id: string | null): string | null {
  const backend = useBackend();
  const [made, setMade] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    return loadAttachmentUrl(
      (attachmentId) => backend.attachments.url(attachmentId),
      id,
      (url) => setMade({ id, url }),
    );
  }, [backend, id]);
  if (!id) return null;
  return made?.id === id ? made.url : null;
}
