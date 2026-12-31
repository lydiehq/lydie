import type { DefinitionInput } from "@lydie/contract";
import { parse, save, schema, serialize, splitFrontmatter } from "@lydie/markdown";
import type { TextConflict } from "@lydie/markdown";
import { generateKeyBetween } from "fractional-indexing";
import type { Node } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import * as Y from "yjs";

import {
  editorSchema,
  readEditorDoc,
  toMarkdownDoc,
  writeEditorDoc,
  writeMarkdown,
} from "./codec.ts";
import type { EditorDoc } from "./codec.ts";
import { readDatabase } from "./database.ts";

// A page in its Y doc, all of it travelling together so the page can be shared alone:
// - the body: the editor's document (`FIELD`), what y-tiptap binds to;
// - the title;
// - the properties: each top-level frontmatter key with the exact text of its lines, last writer
//   wins per key;
// - the bytes of blocks as they were written in a file, for the blocks nobody edited since.
export const META = "meta";
export const PROPERTIES = "properties";
export const SOURCES = "sources";

const OPEN = "\u0001open";
const CLOSE = "\u0001close";
const LEAD = "\u0001lead";
// Between a key that is there more than once and which of them it is.
const AGAIN = "\u0001#";
const EOL = "eol";
// Before the first block, and after the last.
const START = "^";
const END = "$";

type Property = { o: string; t: string };
// A block's text in the file and the gap after it, kept while the block still reads as it did
// (`h`) and, for the gap, while the same block follows (`n`).
type Source = { h: number; t: string; g: string; n: string };

export function title(ydoc: Y.Doc): string {
  const value = ydoc.getMap(META).get("title");
  return typeof value === "string" ? value : "";
}

export function setTitle(ydoc: Y.Doc, value: string, origin?: unknown): void {
  ydoc.transact(() => ydoc.getMap(META).set("title", value), origin);
}

// A page is a folder without a note for as long as its file's text is `without`: what the note
// held when it was removed ("" when there was none). An edit anyone makes, also one made before
// they heard of the removal, brings the note back. null: it has a note.
export function setFolder(ydoc: Y.Doc, without: string | null, origin?: unknown): void {
  const meta = ydoc.getMap(META);
  const value = without === null ? null : hash(without);
  if ((meta.get("folder") ?? null) === value) return;
  ydoc.transact(() => meta.set("folder", value), origin);
}

const KEY = /^("[^"]*"|'[^']*'|[^\s#:\-"'][^:]*?)[ \t]*:(?:[ \t]|\r|\n|$)/;

function split(source: string): { head: [string, string][]; body: string } {
  const end = splitFrontmatter(source)?.to ?? (source.startsWith("\uFEFF") ? 1 : 0);
  const prefix = source.slice(0, end);
  const body = source.slice(end);
  if (!prefix) return { head: [], body };
  const lines = prefix.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  if (lines.length < 2) return { head: [[OPEN, prefix]], body };
  const blocks: [string, string][] = [];
  for (const line of lines.slice(1, -1)) {
    const key = KEY.exec(line)?.[1];
    if (key !== undefined) blocks.push([key.replace(/^["']|["']$/g, ""), line]);
    else if (blocks.length) blocks[blocks.length - 1]![1] += line;
    else blocks.push([LEAD, line]);
  }
  const counts = new Map<string, number>();
  for (const block of blocks) {
    const [key] = block;
    const count = counts.get(key) ?? 0;
    counts.set(key, count + 1);
    if (count) block[0] = `${key}${AGAIN}${count}`;
  }
  return { head: [[OPEN, lines[0]!], ...blocks, [CLOSE, lines.at(-1)!]], body };
}

const LF = "\n";
const CRLF = "\r\n";

// How the page's file ends its lines: as most of them did when it was last read.
const lineEnd = (ydoc: Y.Doc) => (ydoc.getMap(META).get(EOL) === CRLF ? CRLF : LF);

function lineEndOf(text: string): string | null {
  const all = text.split(LF).length - 1;
  const windows = text.split(CRLF).length - 1;
  return all ? (windows * 2 > all ? CRLF : LF) : null;
}

const ended = (text: string, eol: string) => (eol === LF ? text : text.replace(/\r?\n/g, eol));

function rank(key: string, property: Property): string {
  if (key === OPEN || key === LEAD) return "";
  if (key === CLOSE) return "\uffff";
  return property.o;
}

function head(ydoc: Y.Doc): string {
  const map = ydoc.getMap<Property>(PROPERTIES);
  if (map.size === 0) return "";
  const entries = [...map.entries()].sort(([ka, a], [kb, b]) => {
    const ra = rank(ka, a);
    const rb = rank(kb, b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ka === OPEN) return -1;
    if (kb === OPEN) return 1;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const keys = entries.filter(([k]) => k !== OPEN && k !== CLOSE);
  const [open, close] = [map.get(OPEN)?.t ?? "", map.get(CLOSE)?.t ?? ""];
  if (!keys.length) return open.includes("---") && !close ? "" : open && open + close;
  // One device removed the frontmatter while another added a key to it. Without a fence `open` is the
  // byte order mark.
  const fence = `---${lineEnd(ydoc)}`;
  const start = open.includes("---") ? open : open + fence;
  return start + keys.map(([, p]) => p.t).join("") + (close || fence);
}

function writeHead(ydoc: Y.Doc, from: [string, string][], to: [string, string][]) {
  const before = new Map(from);
  const after = new Map(to);
  const map = ydoc.getMap<Property>(PROPERTIES);
  for (const [key] of from) if (!after.has(key)) map.delete(key);
  let previous: string | null = null;
  for (let i = 0; i < to.length; i++) {
    const [key, text] = to[i]!;
    const existing = map.get(key);
    // Not changed here. When it is gone, someone deleted it meanwhile.
    if (before.get(key) === text) {
      previous = existing?.o || previous;
      continue;
    }
    let o = existing?.o;
    if (o === undefined) {
      const next = to.slice(i + 1).find(([k]) => map.get(k)?.o)?.[0];
      let upper = next ? map.get(next)!.o : null;
      if (upper !== null && previous !== null && upper <= previous) upper = null;
      o = key === OPEN || key === CLOSE || key === LEAD ? "" : generateKeyBetween(previous, upper);
    }
    map.set(key, { o, t: text });
    previous = o || previous;
  }
}

// Sets one property as a line of frontmatter (`key: value`), as an operation would.
export function setProperty(ydoc: Y.Doc, key: string, value: string, origin?: unknown): void {
  const fence = `---${lineEnd(ydoc)}`;
  const current = split(head(ydoc)).head;
  const line: [string, string] = [key, `${key}: ${value}${lineEnd(ydoc)}`];
  const next: [string, string][] = [];
  for (const entry of current) {
    if (entry[0] === OPEN || entry[0] === CLOSE) continue;
    if (entry[0].split(AGAIN)[0] !== key) next.push(entry);
    else if (!next.includes(line)) next.push(line);
  }
  if (!next.includes(line)) next.push(line);
  const [open = "", close] = [OPEN, CLOSE].map((k) => current.find((e) => e[0] === k)?.[1]);
  const start = open.includes("---") ? open : open + fence;
  ydoc.transact(() => {
    writeHead(ydoc, current, [[OPEN, start], ...next, [CLOSE, close ?? fence]]);
  }, origin);
}

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const canonical = (block: Node) => serialize(schema.node("doc", null, [block])).trimEnd();

// The body's Markdown, from the document's state alone, so every device that holds the same
// state writes the same bytes whatever order the edits reached it in. A block whose bytes from a
// file are known and that still reads the same gets those bytes; the rest is written canonically.
// `save` then makes the text read back as the document: where the kept bytes already do, they
// stay.
function bodyText(ydoc: Y.Doc, { doc, keys }: EditorDoc): string {
  const md = toMarkdownDoc(doc);
  const eol = lineEnd(ydoc);
  const sources = ydoc.getMap<Source>(SOURCES);
  if (sources.size === 0 || keys.length !== md.childCount) return ended(serialize(md), eol);
  const start = sources.get(START);
  let text = start && start.n === (keys[0] ?? END) ? start.g : "";
  for (let i = 0; i < keys.length; i++) {
    const plain = canonical(md.child(i));
    const source = sources.get(keys[i]!);
    const kept = source && source.h === hash(plain) ? source : null;
    const next = keys[i + 1] ?? END;
    text += kept ? kept.t : ended(plain, eol);
    text += kept && kept.n === next ? kept.g : next === END ? eol : eol + eol;
  }
  return save({ original: text, doc: md }).source;
}

// Remembers the bytes of the blocks in `markdown`, which the document reads back as: only those
// that differ from what would be written anyway, so a page nobody wrote by hand costs nothing.
function remember(ydoc: Y.Doc, markdown: string, keys: string[]) {
  const parsed = parse(markdown);
  const spans = parsed.body.children;
  const eol = lineEnd(ydoc);
  const sources = ydoc.getMap<Source>(SOURCES);
  if (!spans || spans.length !== keys.length || spans.length !== parsed.doc.childCount) return;
  const wanted = new Map<string, Source>();
  const lead = markdown.slice(parsed.body.from, spans[0]?.from ?? parsed.body.to);
  if (lead) wanted.set(START, { h: 0, t: "", g: lead, n: keys[0] ?? END });
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    const plain = canonical(parsed.doc.child(i));
    const t = markdown.slice(span.from, span.to);
    const g = markdown.slice(span.to, spans[i + 1]?.from ?? parsed.body.to);
    const last = i === spans.length - 1;
    if (t === ended(plain, eol) && g === (last ? eol : eol + eol)) continue;
    wanted.set(keys[i]!, { h: hash(plain), t, g, n: keys[i + 1] ?? END });
  }
  for (const key of [...sources.keys()]) if (!wanted.has(key)) sources.delete(key);
  for (const [key, source] of wanted) {
    const known = sources.get(key);
    if (
      !known ||
      known.h !== source.h ||
      known.t !== source.t ||
      known.g !== source.g ||
      known.n !== source.n
    ) {
      sources.set(key, source);
    }
  }
}

// The page's file: its properties as frontmatter, then the body.
export function fileText(ydoc: Y.Doc): string {
  return head(ydoc) + bodyText(ydoc, readEditorDoc(ydoc));
}

export type FileChange =
  | { status: "applied"; text: string }
  // Both the file and the page changed the same lines since `from`, or the file changed a block with
  // something in it that this version cannot write: the page's body is left as it is. `marked` is the
  // merge with markers.
  | { status: "conflict"; text: string; marked: string; conflicts: TextConflict[] };

// Another program changed the file from `from` (the text this device last wrote or read) to
// `to`. Changed properties are set, and the body change is merged into the document as a minimal
// edit, so what others typed meanwhile stays. Returns the text the file should now hold.
export function applyFile(ydoc: Y.Doc, from: string, to: string, origin?: unknown): FileChange {
  const a = split(from);
  const b = split(to);
  let conflict: { marked: string; conflicts: TextConflict[] } | null = null;
  const eol = lineEndOf(to) ?? lineEnd(ydoc);
  ydoc.transact(() => {
    if (eol !== lineEnd(ydoc)) ydoc.getMap(META).set(EOL, eol);
    writeHead(ydoc, a.head, b.head);
  }, origin);
  if (a.body !== b.body) {
    const result = writeMarkdown(
      ydoc,
      { markdown: b.body, base: a.body, previous: a.body },
      origin,
    );
    if (result.status === "conflict") conflict = result;
    else if (result.status === "unfit") conflict = { marked: b.body, conflicts: [] };
    else if (result.status === "applied") {
      const { markdown, keys } = result;
      ydoc.transact(() => remember(ydoc, markdown, keys), origin);
    }
  }
  const text = fileText(ydoc);
  return conflict === null
    ? { status: "applied", text }
    : { status: "conflict", text, marked: conflict.marked, conflicts: conflict.conflicts };
}

// A page from a file's text, as the device that first publishes a folder makes it.
export function fromFile(ydoc: Y.Doc, name: string, text: string, origin?: unknown): void {
  setTitle(ydoc, name, origin);
  applyFile(ydoc, "", text, origin);
}

// An edit made in the editor: `change` gets a transform over the editor's document, and what it
// leaves is written the way the editor's sync plugin writes a transaction.
export function edit(ydoc: Y.Doc, change: (tr: Transform) => void, origin?: unknown): void {
  const tr = new Transform(readEditorDoc(ydoc).doc);
  change(tr);
  writeEditorDoc(ydoc, tr.doc, origin);
}

export { editorSchema };

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

// What a device puts beside a page's snapshot (`ClientOptions.note`): the title and the file's
// text, which is all a device needs to write the page into a folder. A page that is more than
// its file gets none.
export function fileNote(_doc: string, ydoc: Y.Doc): Uint8Array | null {
  if (typeof ydoc.getMap(META).get("folder") === "number" || readDatabase(ydoc)) return null;
  const read = readEditorDoc(ydoc);
  // A newer app would take it for all there is.
  if (read.unfit) return null;
  const name = utf8.encode(title(ydoc));
  const text = utf8.encode(head(ydoc) + bodyText(ydoc, read));
  const out = new Uint8Array(2 + name.byteLength + text.byteLength);
  new DataView(out.buffer).setUint16(0, name.byteLength);
  out.set(name, 2);
  out.set(text, 2 + name.byteLength);
  return out;
}

export type Pages = {
  note(id: string): Uint8Array | null;
  // A document of the caller's own, or null when the page is open.
  copy(id: string): Y.Doc | null;
  doc(id: string): Y.Doc;
};

export type PageFile = {
  title: string;
  text: string;
  // A folder without a note: there is no file (`text` is what a removed one held).
  folder: boolean;
  database: DefinitionInput | null;
};

function fileOf(ydoc: Y.Doc, isOwn = false): PageFile {
  // Before the body is read: what cannot be shown is gone from a document of our own after that.
  const [name, database, start] = [title(ydoc), readDatabase(ydoc), head(ydoc)];
  const text = start + bodyText(ydoc, readEditorDoc(ydoc, isOwn));
  const folder = ydoc.getMap(META).get("folder") === hash(text);
  return { title: name, text, folder, database };
}

// A page's title, file text and database without opening the page on the device: from the note its
// snapshot came with when that still holds, otherwise from a throwaway copy of its bytes.
export function pageFile(pages: Pages, id: string): PageFile {
  const note = pages.note(id);
  if (note) {
    const length = new DataView(note.buffer, note.byteOffset).getUint16(0);
    return {
      title: fromUtf8.decode(note.subarray(2, 2 + length)),
      text: fromUtf8.decode(note.subarray(2 + length)),
      folder: false,
      database: null,
    };
  }
  const copy = pages.copy(id);
  if (!copy) return fileOf(pages.doc(id));
  try {
    return fileOf(copy, true);
  } finally {
    copy.destroy();
  }
}

// The same of a document's state (`Refusal.state`).
export function pageFileOf(state: Uint8Array): PageFile {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, state);
    return fileOf(copy, true);
  } finally {
    copy.destroy();
  }
}

export const fileTextOf = (pages: Pages, id: string): string => pageFile(pages, id).text;
