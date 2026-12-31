import { LydieError } from "@lydie/contract";
import type { LinkKind, LinkSyntax, Warning } from "@lydie/contract";

function mixed(h1: number, h2: number): Sums {
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1, h2];
}

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
export const MARK_LENGTH = 9;

// The same sums, always as long, for marks written one after the other.
export function markOfText(text: string): string {
  let [h1, h2] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  [h1, h2] = mixed(h1, h2);
  return (
    DIGITS[(h2 >>> 15) & 63]! +
    DIGITS[(h2 >>> 9) & 63]! +
    DIGITS[(h2 >>> 3) & 63]! +
    DIGITS[((h2 & 7) << 3) | (h1 >>> 29)]! +
    DIGITS[(h1 >>> 23) & 63]! +
    DIGITS[(h1 >>> 17) & 63]! +
    DIGITS[(h1 >>> 11) & 63]! +
    DIGITS[(h1 >>> 5) & 63]! +
    DIGITS[(h1 & 31) << 1]!
  );
}

// Opaque body version for optimistic concurrency (`expectedVersion`). cyrb53, not cryptographic. Versions are
// stored and sent, so a text must always have the one it had.
//
// One save asks for the version of the text before it and, twice, of the text after it. A text that begins
// as one of the last few did takes that one's sums up from there.
export function bodyVersion(markdown: string): string {
  const { length } = markdown;
  const known = length < SUM_EVERY ? undefined : hashed.find(({ text }) => text === markdown);
  if (known) return known.version;
  const sums: Sums[] = length < SUM_EVERY ? [] : takenUp(markdown);
  let [h1, h2] = sums.at(-1) ?? [0xdeadbeef, 0x41c6ce57];
  for (let i = sums.length * SUM_EVERY; i < length;) {
    const end = Math.min(length, i + SUM_EVERY);
    for (; i < end; i++) {
      const ch = markdown.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    if (i % SUM_EVERY === 0) sums.push([h1, h2]);
  }
  [h1, h2] = mixed(h1, h2);
  const hash = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  const version = `${length.toString(36)}-${hash}`;
  if (length >= SUM_EVERY) hashed = [{ text: markdown, version, sums }, ...hashed.slice(0, 2)];
  return version;
}

const SUM_EVERY = 4096;
type Sums = readonly [number, number];
// The last three texts of some length, with the sums after each `SUM_EVERY` characters.
let hashed: { text: string; version: string; sums: readonly Sums[] }[] = [];

// The sums of the longest beginning that `text` shares with one of them.
function takenUp(text: string): Sums[] {
  let most: readonly Sums[] = [];
  for (const { text: other, sums } of hashed) {
    let shared = 0;
    while (
      shared < sums.length &&
      text.slice(shared * SUM_EVERY, (shared + 1) * SUM_EVERY) ===
        other.slice(shared * SUM_EVERY, (shared + 1) * SUM_EVERY)
    )
      shared++;
    if (shared > most.length) most = sums.slice(0, shared);
  }
  return [...most];
}

export type BodyEditInput = {
  type?: "replace" | "insertBefore" | "insertAfter" | "prepend" | "append";
  oldStr?: string | undefined;
  newStr: string;
  replaceAll?: boolean;
};

// Applies edits in order. Atomic (the default): an edit whose oldStr matches zero times, or more
// than once without `replaceAll`, fails the whole call with an error naming it, so a multi-edit
// never half-applies. `atomic: false` skips such an edit and reports it in `warnings` instead (the
// core replaying an uploaded edit against a body that moved on). prepend/append add newStr as a
// block, a blank line away from the rest.
export function applyEdits(
  markdown: string,
  edits: readonly BodyEditInput[],
  options: { atomic?: boolean } = {},
): { markdown: string; warnings: Warning[] } {
  let text = markdown;
  const warnings: Warning[] = [];
  edits.forEach((edit, editIndex) => {
    const type = edit.type ?? "replace";
    if (type === "append") {
      const head = text.replace(/\s+$/, "");
      text = head ? `${head}\n\n${edit.newStr.replace(/^\n+/, "")}` : edit.newStr;
      if (head && markdown.endsWith("\n") && !text.endsWith("\n")) text += "\n";
      return;
    }
    if (type === "prepend") {
      const tail = text.replace(/^\s+/, "");
      text = tail ? `${edit.newStr.replace(/\s+$/, "")}\n\n${tail}` : edit.newStr;
      return;
    }
    const oldStr = edit.oldStr ?? "";
    const count = oldStr ? text.split(oldStr).length - 1 : 0;
    const problem =
      count === 0
        ? { code: "no_match" as const, message: "oldStr was not found in the body" }
        : count > 1 && !edit.replaceAll
          ? {
              code: "ambiguous_match" as const,
              message: `oldStr matches ${count} times; add context or set replaceAll`,
            }
          : null;
    if (problem && options.atomic === false) {
      warnings.push({ ...problem, editIndex });
      return;
    }
    if (problem) {
      throw new LydieError("invalid_input", `edits[${editIndex}] (${type}): ${problem.message}`, {
        hint: "Nothing was written. Fetch the document and match its Markdown exactly.",
        details: { editIndex, code: problem.code },
      });
    }
    const replacement =
      type === "insertBefore"
        ? edit.newStr + oldStr
        : type === "insertAfter"
          ? oldStr + edit.newStr
          : edit.newStr;
    text = text.split(oldStr).join(replacement);
  });
  return { markdown: text, warnings };
}

export type ExtractedLink = {
  kind: LinkKind;
  syntax: LinkSyntax;
  // Path or title as written, without `#heading`/`#^block` and without `.md` decoding issues.
  target: string;
  heading: string | null;
  blockId: string | null;
  // The `^id` of the block the link sits in, if it has one.
  sourceBlockId: string | null;
};

export type ExtractedBlock = { id: string; type: string; text: string; order: number };

export type ExtractedHeading = { level: number; text: string };

// What the runtime needs from a body. `@lydie/markdown` provides the real implementation (passed as
// `createRuntime({ extract })`); `extract` below is a small regex fallback.
export type Extracted = {
  links: ExtractedLink[];
  // Blocks that carry a `^id`; others are not indexed.
  blocks: ExtractedBlock[];
  headings: ExtractedHeading[];
  tags: string[];
  // Plain text, for previews and for finding a quote in.
  text: string;
  // The words a reader sees, for searching: also in code, and links by what they are called. Default: `text`.
  words?: string;
};

export type Extract = (markdown: string) => Extracted;

const FENCED_CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm;
const INLINE_CODE = /`[^`\n]*`/g;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/;
const WIKILINK = /(!?)\[\[([^\]\n|]*?)(?:\|[^\]\n]*)?\]\]/g;
const MD_LINK = /(!?)\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const NON_MARKDOWN_FILE = /\.(?!md$)[a-z0-9]{1,8}$/i;
const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]{1,64})\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/;
const TAG = /(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

// Splits a link target into its path/title and `#heading` or `#^block` part.
function splitTarget(raw: string): {
  target: string;
  heading: string | null;
  blockId: string | null;
} {
  const hash = raw.indexOf("#");
  if (hash === -1) return { target: raw.trim(), heading: null, blockId: null };
  const target = raw.slice(0, hash).trim();
  const part = raw.slice(hash + 1).trim();
  if (part.startsWith("^")) return { target, heading: null, blockId: part.slice(1) || null };
  // Nested headings are written `#A#B`; the last one is the target.
  const heading = part.split("#").pop()?.trim() || null;
  return { target, heading, blockId: null };
}

type Chunk = { lines: string[]; type: string };

// Top-level blocks: list items and headings are one block per line, other blocks run until a blank
// line. Code is blanked out beforehand so it never yields links, tags or ids.
function chunks(text: string): Chunk[] {
  const out: Chunk[] = [];
  let current: Chunk | null = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      current = null;
      continue;
    }
    const standaloneId = /^\s*\^[A-Za-z0-9-]{1,64}\s*$/.test(line);
    if (standaloneId && out.length > 0) {
      // `^id` on its own line names the block above it (tables, quotes, lists).
      out.at(-1)!.lines.push(line);
      current = null;
      continue;
    }
    const type = HEADING.test(line)
      ? "heading"
      : LIST_ITEM.test(line)
        ? "listItem"
        : line.trimStart().startsWith(">")
          ? "blockquote"
          : line.trimStart().startsWith("|")
            ? "table"
            : "paragraph";
    const continues =
      current && type !== "heading" && type !== "listItem" && current.type !== "heading";
    if (continues && current) current.lines.push(line);
    else {
      current = { lines: [line], type };
      out.push(current);
    }
  }
  return out;
}

// What a link without words of its own is called.
const shownTarget = (target: string) => target.replace(/\.base(?=#|$)/i, "").replace("#", " > ");

function plain(line: string, called = (target: string) => target): string {
  return line
    .replace(BLOCK_ID, "")
    .replace(HEADING, "$2")
    .replace(LIST_ITEM, "")
    .replace(/^\s*>\s?/, "")
    .replace(
      /!?\[\[([^\]|]*?)(?:\|([^\]]*))?\]\]/g,
      (_, t: string, alias?: string) => alias ?? called(t),
    )
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~=`]+/g, "")
    .trim();
}

// A minimal, dependency-free extractor. Good enough for tests and as a fallback; the real one parses
// Markdown properly (@lydie/markdown).
export function extract(markdown: string): Extracted {
  const withoutFrontmatter = markdown.replace(FRONTMATTER, "");
  const text = withoutFrontmatter
    .replace(FENCED_CODE, (code) => code.replace(/[^\n]/g, " "))
    .replace(INLINE_CODE, (code) => " ".repeat(code.length));
  const links: ExtractedLink[] = [];
  const seen = new Set<string>();
  const blocks: ExtractedBlock[] = [];
  const headings: ExtractedHeading[] = [];
  const tags = new Set<string>();
  const add = (link: ExtractedLink) => {
    const key = [
      link.kind,
      link.syntax,
      link.target,
      link.heading,
      link.blockId,
      link.sourceBlockId,
    ].join("\u0000");
    if (link.target === "" || seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };

  chunks(text).forEach((chunk, order) => {
    const body = chunk.lines.join("\n");
    const id = BLOCK_ID.exec(chunk.lines.at(-1)!)?.[1] ?? null;
    if (id) {
      blocks.push({
        id,
        type: chunk.type,
        text: chunk.lines
          .map((line) => plain(line))
          .filter(Boolean)
          .join(" "),
        order,
      });
    }
    if (chunk.type === "heading") {
      const m = HEADING.exec(chunk.lines[0]!)!;
      headings.push({ level: m[1]!.length, text: plain(chunk.lines[0]!) });
    }
    for (const m of body.matchAll(TAG)) tags.add(m[1]!);
    for (const m of body.matchAll(WIKILINK)) {
      const { target, heading, blockId } = splitTarget(m[2]!);
      add({
        kind: m[1] ? "embed" : "link",
        syntax: "wikilink",
        target,
        heading,
        blockId,
        sourceBlockId: id,
      });
    }
    for (const m of body.matchAll(MD_LINK)) {
      const href = m[2]!;
      if (href.startsWith("#") || SCHEME.test(href)) continue;
      const { target, heading, blockId } = splitTarget(safeDecode(href));
      if (!target || NON_MARKDOWN_FILE.test(target)) continue;
      add({
        kind: m[1] ? "embed" : "link",
        syntax: "markdown",
        target,
        heading,
        blockId,
        sourceBlockId: id,
      });
    }
  });
  return {
    links,
    blocks,
    headings,
    tags: [...tags],
    text: text
      .split("\n")
      .map((line) => plain(line))
      .filter(Boolean)
      .join("\n"),
    words: withoutFrontmatter
      .split("\n")
      .filter((line) => !/^ {0,3}(?:`{3,}|~{3,})|^[\s|:-]*-[\s|:-]*$/.test(line))
      .map((line) =>
        plain(
          line.replace(/^\s*\||\|\s*$/g, "").replace(/\s*\|\s*(?![^[]*\]\])/g, "\n"),
          shownTarget,
        ),
      )
      .filter(Boolean)
      .join("\n"),
  };
}

// Only the links. Kept for callers of the first API.
export function extractLinks(markdown: string): ExtractedLink[] {
  return extract(markdown).links;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
