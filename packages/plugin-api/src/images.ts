import { attachmentIdIn, isUuid } from "@lydie/contract";
import type { ImageLoader } from "@lydie/ui";

import { loadAttachmentUrl } from "./attachments.ts";
import type { BackendAttachments } from "./backend.ts";

// Every image whose address comes from content (a page, a property, a profile, a lookup) is shown
// through here: `useImageUrl` in components, `loadImageUrl` in node views. An attachment gets its
// file's URL, an inline image (data:, blob:) stays, and a remote one goes through the backend's
// `remoteImageUrl` when it has one (cloud workspaces), else loads as is (local workspaces).

export type ImageSource =
  | { kind: "attachment"; id: string }
  | { kind: "inline"; url: string }
  | { kind: "remote"; url: string };

// What an image address is; null for any other scheme. A bare file name is the caller's to look up
// among the attachments first.
function imageSourceOf(src: string): ImageSource | null {
  const text = src.trim();
  if (isUuid(text as unknown)) return { kind: "attachment", id: text };
  const id = attachmentIdIn(text);
  if (id) return { kind: "attachment", id };
  if (/^(?:data:image\/|blob:)/i.test(text)) return { kind: "inline", url: text };
  if (/^https?:\/\//i.test(text)) return { kind: "remote", url: text };
  if (text.startsWith("//")) return { kind: "remote", url: `https:${text}` };
  // A relative path loads from the app's own origin.
  if (text && !/^[a-z][a-z\d+.-]*:/i.test(text)) return { kind: "inline", url: text };
  return null;
}

type Attachments = Pick<BackendAttachments, "url" | "remoteImageUrl">;

// Proxy URLs live a day at least; keep them for less.
const REMOTE_TTL_MS = 6 * 60 * 60 * 1000;

const loaders = new WeakMap<Attachments, ImageLoader>();

export function imageLoaderFor(attachments: Attachments): ImageLoader {
  let loader = loaders.get(attachments);
  if (loader) return loader;
  const proxied = new Map<string, { url: string; at: number }>();
  const pending = new Map<string, Promise<string | null>>();
  const remote = (url: string): Promise<string | null> => {
    const ask = attachments.remoteImageUrl;
    if (!ask) return Promise.resolve(url);
    let answer = pending.get(url);
    if (!answer) {
      answer = ask.call(attachments, url).then(
        (made) => {
          // None may only mean offline: the next view asks again.
          if (made) proxied.set(url, { url: made, at: Date.now() });
          return made;
        },
        () => null,
      );
      pending.set(url, answer);
      void answer.finally(() => pending.delete(url));
    }
    return answer;
  };
  loader = {
    peek(src) {
      const source = imageSourceOf(src);
      if (!source) return null;
      if (source.kind === "inline") return source.url;
      if (source.kind === "attachment") return undefined;
      if (!attachments.remoteImageUrl) return source.url;
      const hit = proxied.get(source.url);
      return hit && Date.now() - hit.at < REMOTE_TTL_MS ? hit.url : undefined;
    },
    load(src, onUrl) {
      const source = imageSourceOf(src);
      if (!source || source.kind === "inline") {
        onUrl(source?.url ?? null);
        return () => {};
      }
      if (source.kind === "attachment") {
        return loadAttachmentUrl((id) => attachments.url(id), source.id, onUrl);
      }
      let live = true;
      void remote(source.url).then((url) => {
        if (live) onUrl(url);
      });
      return () => {
        live = false;
      };
    },
  };
  loaders.set(attachments, loader);
  return loader;
}

// The URL for an image from content, handed to `onUrl` (null: nothing to show); the returned
// function cancels. For node views and other code outside React (`useImageUrl` in components).
export function loadImageUrl(
  attachments: Attachments,
  src: string,
  onUrl: (url: string | null) => void,
): () => void {
  const loader = imageLoaderFor(attachments);
  const known = loader.peek(src);
  if (known !== undefined) {
    onUrl(known);
    return () => {};
  }
  return loader.load(src, onUrl);
}
