// An Evernote export (.enex) read a note at a time. An export holds every attachment as base64
// inside the XML and can be many gigabytes, so the file is never read whole: attachments are
// skipped over by offset and decoded from their slice of the file when the import writes them.

import { Md5 } from "./md5.ts";

export type EnexResource = {
  mime: string;
  fileName: string | null;
  // The MD5 `en-media` names it by; null when the note embeds nothing, so it was not computed.
  hash: string | null;
  size: number;
  read(): Promise<Uint8Array>;
};

export type EnexTask = {
  title: string;
  done: boolean;
  // The `--en-id` of the placeholder in the note's body where its group is shown.
  group: string | null;
  due: string | null;
};

export type EnexNote = {
  title: string;
  // ISO 8601, UTC.
  created: string | null;
  updated: string | null;
  reminder: string | null;
  tags: string[];
  author: string | null;
  sourceUrl: string | null;
  // The body: ENML, the inside of `<en-note>` included.
  content: string;
  resources: EnexResource[];
  tasks: EnexTask[];
};

export type EnexOptions = {
  signal?: AbortSignal;
  // Bytes of the file read so far.
  onProgress?(bytes: number): void;
  // How much of the file is searched, and of an attachment decoded, at a time.
  windowBytes?: number;
  chunkBytes?: number;
};

export class EnexError extends Error {}

const WINDOW = 4 * 1024 * 1024;
const CHUNK = 3 * 1024 * 1024;

const bytes = (text: string) => new TextEncoder().encode(text);
const NOTE = [bytes("<note>")];
const INSIDE = [bytes("<![CDATA["), bytes("<data"), bytes("<alternate-data"), bytes("</note>")];
const CDATA_END = [bytes("]]>")];
const TAG_END = [bytes(">")];
const DATA_END = [bytes("</data>")];
const ALTERNATE_END = [bytes("</alternate-data>")];

type Found = { at: number; which: number };

// Finds byte sequences in a file through a window that moves forward.
class Cursor {
  private buffer = new Uint8Array(0);
  private start = 0;

  constructor(
    private blob: Blob,
    private window: number,
  ) {}

  private async load(at: number) {
    this.start = at;
    this.buffer = new Uint8Array(await this.blob.slice(at, at + this.window).arrayBuffer());
  }

  // The first of `needles` (which all start with the same byte) at or after `from`.
  async find(from: number, needles: readonly Uint8Array[]): Promise<Found | null> {
    const first = needles[0]![0]!;
    const longest = Math.max(...needles.map((n) => n.length));
    let at = from;
    while (at < this.blob.size) {
      if (at < this.start || at >= this.start + this.buffer.length) await this.load(at);
      const index = this.buffer.indexOf(first, at - this.start);
      if (index === -1) {
        at = this.start + this.buffer.length;
        continue;
      }
      const end = this.start + this.buffer.length;
      if (index + longest > this.buffer.length && end < this.blob.size) {
        at = this.start + index;
        await this.load(at);
        continue;
      }
      for (const [which, needle] of needles.entries()) {
        if (needle.every((byte, i) => this.buffer[index + i] === byte)) {
          return { at: this.start + index, which };
        }
      }
      at = this.start + index + 1;
    }
    return null;
  }

  async text(from: number, to: number): Promise<string> {
    if (from >= this.start && to <= this.start + this.buffer.length) {
      return new TextDecoder().decode(this.buffer.subarray(from - this.start, to - this.start));
    }
    return this.blob.slice(from, to).text();
  }
}

function binary(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function decodeRange(
  blob: Blob,
  from: number,
  to: number,
  { signal, chunkBytes = CHUNK }: EnexOptions,
  each: (chunk: Uint8Array) => void,
) {
  let carry = "";
  for (let at = from; at < to; at += chunkBytes) {
    if (signal?.aborted) throw new DOMException("The import was stopped", "AbortError");
    const slice = await blob.slice(at, Math.min(to, at + chunkBytes)).text();
    const text = carry + slice.replace(/[^A-Za-z0-9+/]/g, "");
    const whole = text.length - (text.length % 4);
    carry = text.slice(whole);
    if (whole) each(binary(text.slice(0, whole)));
  }
  // One character alone is no byte.
  if (carry.length > 1) each(binary(carry));
}

async function readRange(
  blob: Blob,
  from: number,
  to: number,
  options: EnexOptions,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  await decodeRange(blob, from, to, { chunkBytes: options.chunkBytes }, (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
  });
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : +name.slice(1);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// The text of an element's inside: CDATA sections as they are, the rest with entities decoded.
function textOf(inner: string): string {
  let out = "";
  let at = 0;
  while (at < inner.length) {
    const open = inner.indexOf("<![CDATA[", at);
    if (open === -1) break;
    const close = inner.indexOf("]]>", open);
    out += decodeEntities(inner.slice(at, open));
    out += inner.slice(open + 9, close === -1 ? inner.length : close);
    at = close === -1 ? inner.length : close + 3;
  }
  return (out + decodeEntities(inner.slice(at))).trim();
}

type XmlElement = { name: string; inner: string };

// The elements directly inside `xml`. Enough XML for an export: no namespaces, and nothing nests
// inside an element of its own name.
function children(xml: string): XmlElement[] {
  const out: XmlElement[] = [];
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    if (open === -1) break;
    if (xml.startsWith("<![CDATA[", open)) {
      const close = xml.indexOf("]]>", open);
      at = close === -1 ? xml.length : close + 3;
      continue;
    }
    const tagEnd = xml.indexOf(">", open);
    if (tagEnd === -1) break;
    const name = /^<([A-Za-z][\w:.-]*)/.exec(xml.slice(open, open + 64))?.[1];
    if (!name || xml[tagEnd - 1] === "/") {
      if (name) out.push({ name, inner: "" });
      at = tagEnd + 1;
      continue;
    }
    const closing = `</${name}>`;
    let close = tagEnd + 1;
    for (;;) {
      const end = xml.indexOf(closing, close);
      const cdata = xml.indexOf("<![CDATA[", close);
      if (cdata === -1 || end === -1 || end < cdata) {
        close = end;
        break;
      }
      const cdataEnd = xml.indexOf("]]>", cdata);
      if (cdataEnd === -1) {
        close = -1;
        break;
      }
      close = cdataEnd + 3;
    }
    if (close === -1) break;
    out.push({ name, inner: xml.slice(tagEnd + 1, close) });
    at = close + closing.length;
  }
  return out;
}

// "20200528T141404Z"
function timestamp(text: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text ?? "");
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

type Range = { from: number; to: number; hash: string | null; size: number };

function parseNote(xml: string, ranges: Range[], blob: Blob, options: EnexOptions): EnexNote {
  const note: EnexNote = {
    title: "",
    created: null,
    updated: null,
    reminder: null,
    tags: [],
    author: null,
    sourceUrl: null,
    content: "",
    resources: [],
    tasks: [],
  };
  const first = (list: XmlElement[], name: string) => {
    const found = list.find((e) => e.name === name);
    return found ? textOf(found.inner) : undefined;
  };
  let range = 0;
  for (const element of children(children(xml)[0]?.inner ?? "")) {
    const { name, inner } = element;
    if (name === "title") note.title = textOf(inner);
    else if (name === "created") note.created = timestamp(textOf(inner));
    else if (name === "updated") note.updated = timestamp(textOf(inner));
    else if (name === "tag") note.tags.push(textOf(inner));
    else if (name === "content") note.content = textOf(inner);
    else if (name === "note-attributes") {
      const attributes = children(inner);
      note.author = first(attributes, "author") || null;
      note.sourceUrl = first(attributes, "source-url") || null;
      note.reminder = timestamp(first(attributes, "reminder-time"));
    } else if (name === "task") {
      const fields = children(inner);
      note.tasks.push({
        title: first(fields, "title") ?? "",
        done: first(fields, "taskStatus") === "completed",
        group: first(fields, "taskGroupNoteLevelID") || null,
        due: timestamp(first(fields, "dueDate")),
      });
    } else if (name === "resource") {
      const fields = children(inner);
      if (!fields.some((f) => f.name === "data")) continue;
      const data = ranges[range++];
      if (!data) continue;
      const attributes = children(
        fields.find((f) => f.name === "resource-attributes")?.inner ?? "",
      );
      note.resources.push({
        mime: first(fields, "mime") ?? "",
        fileName: first(attributes, "file-name") || null,
        hash: data.hash,
        size: data.size,
        read: () => readRange(blob, data.from, data.to, options),
      });
    }
  }
  return note;
}

// The notes of an export in the order it has them. Throws `EnexError` for a file that is not one;
// one that ends inside a note gives the notes before it, then throws.
export async function* readEnex(blob: Blob, options: EnexOptions = {}): AsyncGenerator<EnexNote> {
  const { signal, onProgress } = options;
  const cursor = new Cursor(blob, options.windowBytes ?? WINDOW);
  const head = await blob.slice(0, 4096).text();
  if (!/<en-export[\s>]/.test(head)) throw new EnexError("This is not an Evernote export.");
  const cut = () => new EnexError("The file ends in the middle of a note.");

  let at = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException("The import was stopped", "AbortError");
    const open = await cursor.find(at, NOTE);
    if (!open) return;
    const parts: string[] = [];
    const ranges: Range[] = [];
    let from = open.at;
    let scan = open.at;
    for (;;) {
      const next = await cursor.find(scan, INSIDE);
      if (!next) throw cut();
      if (next.which === 0) {
        const end = await cursor.find(next.at, CDATA_END);
        if (!end) throw cut();
        scan = end.at + 3;
        continue;
      }
      if (next.which === 3) {
        parts.push(await cursor.text(from, next.at + 7));
        at = next.at + 7;
        break;
      }
      const tagEnd = await cursor.find(next.at, TAG_END);
      if (!tagEnd) throw cut();
      const tag = await cursor.text(next.at, tagEnd.at + 1);
      const alternate = next.which === 2;
      // "<database>" and the like.
      if (!/^<(alternate-)?data[\s>]/.test(tag) || tag.endsWith("/>")) {
        scan = tagEnd.at + 1;
        continue;
      }
      const end = await cursor.find(tagEnd.at + 1, alternate ? ALTERNATE_END : DATA_END);
      if (!end) throw cut();
      parts.push(await cursor.text(from, tagEnd.at + 1));
      if (!alternate) {
        const seen = parts.join("");
        const range: Range = { from: tagEnd.at + 1, to: end.at, hash: null, size: 0 };
        // The body comes before the attachments; one that embeds none needs no hashes.
        if (!seen.includes("</content>") || seen.includes("<en-media")) {
          const md5 = new Md5();
          await decodeRange(blob, range.from, range.to, options, (chunk) => {
            md5.update(chunk);
            range.size += chunk.length;
          });
          range.hash = md5.hex();
        } else {
          range.size = Math.floor(((range.to - range.from) * 3) / 4);
        }
        ranges.push(range);
      }
      from = end.at;
      scan = end.at;
      onProgress?.(scan);
    }
    onProgress?.(at);
    yield parseNote(parts.join(""), ranges, blob, options);
  }
}
