// Copies a clip's pictures into the workspace on save, so they outlive the address they were
// clipped from (signed CDN links expire, sites change). Each one is fetched, hashed, stored where the
// clip goes (a cloud workspace through `inbox.prepareUpload`, a folder through the desktop app) and
// referred to as `![[<filename>]]`; one that can't be copied, for whatever reason, stays a linked
// image. Pure: fetching, hashing and storing are passed in.
import { LYDIE_VERSION, LYDIE_VERSION_HEADER, normaliseContentType } from "@lydie/contract";

import type { Clip } from "./clip/build.ts";
import type { CaptureTarget } from "./connection.ts";
import { normaliseApiUrl } from "./connection.ts";

export const MAX_IMAGES = 20;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export type ClipAttachment = {
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
};

export type FetchedImage = { bytes: Uint8Array; contentType: string };
export type ImageFetcher = (url: string, signal: AbortSignal) => Promise<FetchedImage>;
export type Hasher = (bytes: Uint8Array) => Promise<string>;

export type CopyOptions = {
  fetchImage: ImageFetcher;
  hash: Hasher;
  fetcher?: typeof fetch;
  onProgress?: (done: number, total: number) => void;
  concurrency?: number;
  // The whole copy: what isn't done by then stays linked and the clip is saved.
  budgetMs?: number;
  imageTimeoutMs?: number;
};

type ImageRef = { start: number; end: number; url: string };

// `![alt](url "title")`, with the alt's escapes and an angle-bracketed or bare destination.
const IMAGE =
  /!\[((?:\\.|[^\\\]])*)\]\(\s*(<(?:\\.|[^\\>\n])*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))?\s*\)/g;
const CODE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$|`[^`\n]+`/gm;

function destinationUrl(raw: string): string {
  const inner = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  return inner.replace(/\\(.)/g, "$1");
}

// Remote images in the Markdown, outside code. An image that is itself a link's text stays put:
// an embed can't be one.
export function remoteImageRefs(markdown: string): ImageRef[] {
  const code = [...markdown.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length]);
  const refs: ImageRef[] = [];
  for (const match of markdown.matchAll(IMAGE)) {
    const start = match.index;
    const end = start + match[0].length;
    if (code.some(([from, to]) => start >= from! && start < to!)) continue;
    if (markdown[start - 1] === "[" && markdown.startsWith("](", end)) continue;
    const url = destinationUrl(match[2] ?? "");
    if (/^https?:\/\//i.test(url)) refs.push({ start, end, url });
  }
  return refs;
}

export function remoteImages(markdown: string): string[] {
  return [...new Set(remoteImageRefs(markdown).map((r) => r.url))].slice(0, MAX_IMAGES);
}

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/heic": "heic",
};

// By the bytes, for servers that send no type or a generic one.
export function sniffImageType(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((v, i) => bytes[offset + i] === v);
  const ascii = (offset: number, text: string) => at(offset, ...new TextEncoder().encode(text));
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(4, "ftypavif") || ascii(4, "ftypavis")) return "image/avif";
  if (ascii(4, "ftypheic") || ascii(4, "ftypheix") || ascii(4, "ftypmif1")) return "image/heic";
  return null;
}

function imageType(image: FetchedImage): string | null {
  const declared = normaliseContentType(image.contentType || "");
  if (EXTENSIONS[declared]) return declared;
  return sniffImageType(image.bytes);
}

function safeName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
}

// "<prefix>-<n>" for a clip that names its images (a post's author and id), else the address's
// file name, without its extension, which follows the bytes.
export function imageStem(url: string, prefix: string | undefined, index: number): string {
  if (prefix && safeName(prefix)) return `${safeName(prefix)}-${index + 1}`;
  let base: string;
  try {
    base = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    base = "";
  }
  return safeName(base.replace(/\.[a-z0-9]{1,5}$/i, "")) || "image";
}

function uniqueName(stem: string, extension: string, taken: Set<string>): string {
  let name = `${stem}.${extension}`;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}.${extension}`;
  taken.add(name.toLowerCase());
  return name;
}

function rewrite(markdown: string, names: Map<string, string>): string {
  let out = "";
  let last = 0;
  for (const ref of remoteImageRefs(markdown)) {
    const name = names.get(ref.url);
    if (!name) continue;
    out += `${markdown.slice(last, ref.start)}![[${name}]]`;
    last = ref.end;
  }
  return out + markdown.slice(last);
}

export function toHex(digest: ArrayBuffer): string {
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const sha256: Hasher = async (bytes) =>
  toHex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));

// The destination takes no files at all (an older server or app, a key without the scope): the
// clip keeps every image linked.
export class UploadsRefused extends Error {}

export type StoredImage = Omit<ClipAttachment, "filename"> & { bytes: Uint8Array };
// Stores one image's bytes; false when this one could not be stored.
export type ImageStore = (image: StoredImage, signal: AbortSignal) => Promise<boolean>;

type Prepared = { upload: { url: string; headers?: Record<string, string> } | null };

// A cloud workspace's store: `inbox.prepareUpload`, then a PUT when the bytes are new to it.
export function cloudImageStore(
  connection: CaptureTarget,
  fetcher: typeof fetch = fetch,
): ImageStore {
  const api = `${normaliseApiUrl(connection.apiUrl)}/v1/workspaces/${encodeURIComponent(connection.workspaceId)}`;
  const headers = {
    Authorization: `Bearer ${connection.token.trim()}`,
    "Content-Type": "application/json",
    [LYDIE_VERSION_HEADER]: LYDIE_VERSION,
  };
  return async ({ bytes, contentType, size, sha256: hash }, signal) => {
    const response = await fetcher(`${api}/inbox/uploads`, {
      method: "POST",
      headers,
      body: JSON.stringify({ contentType, size, sha256: hash }),
      signal,
    });
    if ([401, 403, 404, 405].includes(response.status)) throw new UploadsRefused();
    if (!response.ok) return false;
    const prepared = (await response.json()) as Prepared;
    if (!prepared.upload) return true;
    const put = await fetcher(prepared.upload.url, {
      method: "PUT",
      headers: prepared.upload.headers ?? {},
      body: bytes as Uint8Array<ArrayBuffer>,
      signal,
    });
    return put.ok;
  };
}

export function copyImages(
  connection: CaptureTarget,
  clip: Clip,
  options: CopyOptions,
): Promise<Clip> {
  return copyImagesTo(cloudImageStore(connection, options.fetcher ?? fetch), clip, options);
}

export async function copyImagesTo(
  store: ImageStore,
  clip: Clip,
  options: Omit<CopyOptions, "fetcher">,
): Promise<Clip> {
  const urls = remoteImages(clip.markdown);
  if (!urls.length) return clip;
  const overall = new AbortController();
  const timer = setTimeout(() => overall.abort(), options.budgetMs ?? 15_000);
  const stored: (Omit<ClipAttachment, "filename"> | null)[] = urls.map(() => null);
  let done = 0;
  let refused = false;
  options.onProgress?.(0, urls.length);

  const copyOne = async (url: string, index: number) => {
    const signal = AbortSignal.any([
      overall.signal,
      AbortSignal.timeout(options.imageTimeoutMs ?? 10_000),
    ]);
    const image = await options.fetchImage(url, signal);
    const contentType = imageType(image);
    const size = image.bytes.byteLength;
    if (!contentType || size === 0 || size > MAX_IMAGE_BYTES) return;
    const hash = await options.hash(image.bytes);
    signal.throwIfAborted();
    if (!(await store({ bytes: image.bytes, contentType, size, sha256: hash }, signal))) return;
    stored[index] = { contentType, size, sha256: hash };
  };

  let next = 0;
  const worker = async () => {
    while (next < urls.length && !refused && !overall.signal.aborted) {
      const index = next++;
      try {
        await copyOne(urls[index]!, index);
      } catch (error) {
        if (error instanceof UploadsRefused) {
          refused = true;
          overall.abort();
        }
      }
      options.onProgress?.(++done, urls.length);
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(options.concurrency ?? 4, urls.length) }, worker),
    );
  } finally {
    clearTimeout(timer);
  }
  if (refused) return clip;

  const taken = new Set<string>();
  const names = new Map<string, string>();
  const attachments: ClipAttachment[] = [];
  stored.forEach((attachment, index) => {
    if (!attachment) return;
    const url = urls[index]!;
    const stem = imageStem(url, clip.imagePrefix, attachments.length);
    const filename = uniqueName(stem, EXTENSIONS[attachment.contentType]!, taken);
    names.set(url, filename);
    attachments.push({ ...attachment, filename });
  });
  if (!attachments.length) return clip;
  return { ...clip, markdown: rewrite(clip.markdown, names), attachments };
}
