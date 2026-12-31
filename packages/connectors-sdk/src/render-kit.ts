import { attachmentIdIn, slugify } from "@lydie/contract";
import {
  extract,
  type LinkRef,
  parse,
  readImageAlias,
  type Span,
  splitImageAlt,
} from "@lydie/markdown";
import YAML from "yaml";

import { renderMarkdown, type RenderOptions, targetName } from "./html";
import type { RenderHelpers, SourceDocument } from "./types";

// Shared rendering for connectors: Lydie Markdown → Markdown for static sites (as small splices
// of the source, so remote edits can be mapped back) and → safe HTML for CMSs. Pure, like
// types.ts.

export { slugify };

export function frontmatter(fields: Record<string, unknown>): string {
  const clean = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null),
  );
  if (Object.keys(clean).length === 0) return "";
  return `---\n${YAML.stringify(clean, { lineWidth: 0 }).trimEnd()}\n---\n\n`;
}

// Splits `---` frontmatter from a file. Invalid YAML yields null properties and the whole text as
// the body, so nothing is lost.
export function splitFrontmatter(text: string): {
  properties: Record<string, unknown> | null;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { properties: null, body: text };
  try {
    const parsed: unknown = YAML.parse(match[1]!);
    const properties =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { properties, body: text.slice(match[0].length).replace(/^\r?\n/, "") };
  } catch {
    return { properties: null, body: text };
  }
}

// --- Properties ---------------------------------------------------------------------------------

export function prop(doc: SourceDocument, ...names: string[]): unknown {
  for (const name of names) {
    const value = doc.properties[name];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

export function stringProp(doc: SourceDocument, ...names: string[]): string | undefined {
  const value = prop(doc, ...names);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function listProp(doc: SourceDocument, ...names: string[]): string[] {
  const value = prop(doc, ...names);
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim().replace(/^#/, ""))
      .filter(Boolean);
  }
  return [];
}

export function boolProp(doc: SourceDocument, ...names: string[]): boolean | undefined {
  const value = prop(doc, ...names);
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "yes") return true;
  if (value === "false" || value === "no") return false;
  return undefined;
}

// --- Attachments in bodies ---------------------------------------------------------------------

// How a body points at an attachment: `attachment:<id>`, the API's attachment URLs
// (`…/attachments/<id>/content…`), or `![[file.png]]` by filename.
const FILE_EXTENSION = /\.[a-z0-9]{1,8}$/i;

export { attachmentIdIn };

export function looksLikeFile(ref: string): boolean {
  return FILE_EXTENSION.test(ref) && !/\.(md|base)$/i.test(ref);
}

// Link targets in a body that may be attachments (images, file embeds, links to files).
export function assetRefs(markdown: string): string[] {
  const refs = new Set<string>();
  for (const link of extract(markdown).links) {
    if (link.block < 0) continue;
    const file =
      link.kind !== "wikilink" && !isWebTarget(link.target) && looksLikeFile(link.target);
    if (attachmentIdIn(link.target) || file) refs.add(link.target);
  }
  return [...refs];
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|svg|heic)$/i;

// --- Markdown → Markdown -------------------------------------------------------------------------

export type MarkdownOptions = RenderHelpers & {
  // Obsidian callouts: keep `> [!note]` (GitHub, Astro and Hugo with plugins render it) or turn
  // them into `:::note[Title]` admonitions (Docusaurus).
  callouts: "keep" | "admonitions";
};

const escapeLinkText = (text: string) => text.replace(/([[\]\\])/g, "\\$1");

function anchor(heading: string | null): string {
  return heading ? `#${slugify(heading)}` : "";
}

function wikiLabel(link: LinkRef, options: MarkdownOptions): string | null {
  if (link.alias) return link.alias;
  const name = targetName(link.target, options.titleOf);
  if (name === null && link.kind === "embed") return null;
  const base = (name ?? link.target).split("/").pop()!.replace(/\.md$/i, "");
  return link.heading ? `${base} > ${link.heading}` : base;
}

// Ranges of fenced/indented code, where nothing is rewritten: at any depth (callouts, lists,
// column rows), and inside the admonitions of a pulled file, which parse as raw blocks.
const DIRECTIVE = /^(:{3,}[A-Za-z][^\r\n]*\r?\n)([\s\S]*?)\r?\n:{3,}[ \t]*$/;
type Block = ReturnType<typeof parse>["doc"];
function codeRanges(markdown: string, offset = 0): Array<[number, number]> {
  const { doc, body } = parse(markdown);
  const ranges: Array<[number, number]> = [];
  const visit = (node: Block, span: Span | undefined) => {
    if (!span) return;
    if (node.type.name === "codeBlock") {
      ranges.push([offset + span.from, offset + span.to]);
    } else if (node.type.name === "rawBlock") {
      const directive = DIRECTIVE.exec(markdown.slice(span.from, span.to));
      if (directive) {
        const start = offset + span.from + directive[1]!.length;
        ranges.push(...codeRanges(directive[2]!, start));
      }
    } else if (span.children) {
      node.forEach((child, _offset, i) => visit(child, span.children![i]));
    }
  };
  doc.forEach((child, _offset, i) => visit(child, body.children?.[i]));
  return ranges;
}

const inRanges = (pos: number, ranges: Array<[number, number]>) =>
  ranges.some(([from, to]) => pos >= from && pos < to);

// Rewrites links, embeds and images for a static site, splicing only those ranges. Returns the
// text and the [rendered, source] pairs of every splice.
export function toSiteMarkdown(
  source: string,
  options: MarkdownOptions,
): { text: string; rewrites: Array<[string, string]> } {
  const rewrites: Array<[string, string]> = [];
  // Obsidian comments and block ids mean nothing on a website. They go first, then the blocks
  // that hold other blocks (CONTAINERS), so what those record is what a pull finds once it has
  // restored the links inside them (see fromSiteMarkdown).
  let code = codeRanges(source);
  let markdown = source.replace(/%%[\s\S]*?%%/g, (match, offset: number) =>
    inRanges(offset, code) ? match : "",
  );
  code = codeRanges(markdown);
  markdown = markdown.replace(/[ \t]\^[A-Za-z0-9-]+[ \t]*$/gm, (match, offset: number) =>
    inRanges(offset, code) ? match : "",
  );
  markdown = stackColumns(markdown, rewrites);
  if (options.callouts === "admonitions") markdown = admonitions(markdown, rewrites);
  markdown = bareTables(markdown, rewrites);
  const splices: Array<{ from: number; to: number; text: string }> = [];
  for (const link of extract(markdown).links) {
    if (link.block < 0) continue;
    const source = markdown.slice(link.from, link.to);
    const replacement = rewriteLink(link, source, options);
    if (replacement !== null && replacement !== source) {
      splices.push({ from: link.from, to: link.to, text: replacement });
    }
  }
  let text = "";
  let at = 0;
  for (const splice of splices.sort((a, b) => a.from - b.from)) {
    if (splice.from < at) continue;
    text += markdown.slice(at, splice.from) + splice.text;
    rewrites.push([splice.text, markdown.slice(splice.from, splice.to)]);
    at = splice.to;
  }
  text += markdown.slice(at);
  return { text, rewrites };
}

// Rewrites of blocks that hold other blocks, told apart by their source, innermost first: a
// callout can sit in a column row, so a row is stacked before its callouts become admonitions.
const COLUMN_ROW = /^:{4,}columns[ \t]*\r?\n/;
const CALLOUT = /^> ?\[![A-Za-z-]+\]/;
const SIZED_TABLE = /^[ \t>]*:::table\{/;
const CONTAINERS = [SIZED_TABLE, CALLOUT, COLUMN_ROW];

// No static site generator knows `::::columns`: a row's columns become its blocks one after
// another, and a pull of an unchanged row brings the layout back.
function stackColumns(text: string, rewrites: Array<[string, string]>): string {
  if (!text.includes(":::column")) return text;
  const { doc, body } = parse(text);
  const rows: Array<{ from: number; to: number; text: string }> = [];
  doc.forEach((node, _offset, i) => {
    const span = body.children?.[i];
    if (node.type.name !== "columnList" || !span?.children) return;
    const columns = span.children.map((column) => {
      const blocks = column.children;
      if (blocks?.length) return text.slice(blocks[0]!.from, blocks[blocks.length - 1]!.to);
      // Without block ranges: the column less its opening and closing fence lines.
      return text
        .slice(column.from, column.to)
        .replace(/^[^\n]*\n?/, "")
        .replace(/\n?:{3,}[ \t]*$/, "");
    });
    const stacked = columns.filter((column) => column.trim() !== "").join("\n\n");
    rows.push({ from: span.from, to: span.to, text: stacked });
    rewrites.push([stacked, text.slice(span.from, span.to)]);
  });
  let out = "";
  let at = 0;
  for (const row of rows) {
    out += text.slice(at, row.from) + row.text;
    at = row.to;
  }
  return out + text.slice(at);
}

// A Markdown link or image that already says where it goes on the web: a URL, a path from the
// site's root, an anchor. Those are the author's (a file that came from the destination is full
// of them) and are never rewritten or taken apart.
const isWebTarget = (target: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("#");

// A person (`lydie:user/<id>`) or a reminder, which only Lydie opens and which names who it is by id:
// out of the app it is its words.
const isAppLink = (link: LinkRef) => link.kind === "markdown" && /^lydie:/i.test(link.target);

// Lydie Markdown for a reader outside the workspace, otherwise as written.
export function withoutAppLinks(markdown: string): string {
  let out = "";
  let at = 0;
  for (const link of extract(markdown)
    .links.filter((l) => l.block >= 0 && isAppLink(l))
    .sort((a, b) => a.from - b.from)) {
    if (link.from < at) continue;
    out += markdown.slice(at, link.from) + escapeLinkText(link.alias ?? "");
    at = link.to;
  }
  return out + markdown.slice(at);
}

function rewriteLink(link: LinkRef, source: string, options: MarkdownOptions): string | null {
  if (isAppLink(link)) return escapeLinkText(link.alias ?? "");
  const attachment = attachmentIdIn(link.target) !== null;
  if (!attachment && link.kind !== "wikilink" && isWebTarget(link.target)) return null;
  const isAsset = attachment || (link.kind !== "wikilink" && looksLikeFile(link.target));
  if (isAsset) {
    const url = options.assetUrl(link.target);
    // A width and an alignment (`![[pic.png|right|300]]`, `![A cat|right|300](cat.png)`) are
    // Lydie's and Obsidian's syntax: elsewhere they would be read as the alt text.
    const alias =
      link.kind === "image"
        ? splitImageAlt(link.alias).alt || null
        : link.kind === "embed"
          ? readImageAlias(link.alias).alt || null
          : link.alias;
    const alt = alias ?? link.target.split("/").pop()!.replace(FILE_EXTENSION, "");
    if (!url) return link.kind === "markdown" ? escapeLinkText(alt) : "";
    if (link.kind === "markdown") return `[${escapeLinkText(alt)}](${url})`;
    if (link.kind === "image" || IMAGE_FILE.test(link.target)) {
      return `![${escapeLinkText(alt)}](${url})`;
    }
    return `[${escapeLinkText(alt)}](${url})`;
  }
  if (link.kind === "image") return null;
  if (link.kind === "markdown") {
    // Links to other documents resolve like wiki links; one that names no document stays as
    // written (it may be right at the destination, and plain text would lose it for good).
    const url = options.resolveLink(link.target);
    const label = link.alias ?? link.target;
    return url ? `[${escapeLinkText(label)}](${url}${anchor(link.heading)})` : null;
  }
  // Wiki links and note embeds.
  const url = link.target ? options.resolveLink(link.target) : null;
  const label = wikiLabel(link, options);
  if (label === null) return "";
  if (!link.target && link.heading) return `[${escapeLinkText(label)}](${anchor(link.heading)})`;
  if (!url) return escapeLinkText(label);
  return `[${escapeLinkText(label)}](${url}${anchor(link.heading)})`;
}

// A table's column widths (`:::table{widths="…"}` around it) mean nothing to a static site
// generator: the table goes without them, and a pull of the unchanged table brings them back. By
// line, with the lines' prefix, since the table may be in a callout or an admonition by now.
function bareTables(text: string, rewrites: Array<[string, string]>): string {
  if (!text.includes(":::table{")) return text;
  const code = codeRanges(text);
  return text.replace(
    /^([ \t>]*):::table\{widths="[^"\r\n]*"\}[ \t]*\r?\n((?:\1(?!:::).*\r?\n)+?)\1:::[ \t]*(\r?\n|$)/gm,
    (whole: string, _prefix: string, table: string, eol: string, offset: number) => {
      if (inRanges(offset, code)) return whole;
      const out = eol ? table : table.replace(/\r?\n$/, "");
      rewrites.push([out, whole]);
      return out;
    },
  );
}

// `> [!tip] Title` blockquotes → `:::tip[Title]` … `:::`.
function admonitions(text: string, rewrites: Array<[string, string]>): string {
  const KINDS: Record<string, string> = {
    note: "note",
    info: "info",
    tip: "tip",
    hint: "tip",
    success: "tip",
    warning: "warning",
    caution: "warning",
    attention: "warning",
    danger: "danger",
    error: "danger",
    bug: "danger",
    important: "info",
  };
  const code = codeRanges(text);
  return text.replace(
    /^> ?\[!([A-Za-z-]+)\][+-]?[ \t]*(.*)\r?\n((?:>.*(?:\r?\n|$))*)/gm,
    (whole: string, kind: string, title: string, body: string, offset: number) => {
      if (inRanges(offset, code)) return whole;
      const type = KINDS[kind.toLowerCase()] ?? "note";
      const inner = body
        .split(/\r?\n/)
        .filter((line, i, all) => i < all.length - 1 || line !== "")
        .map((line) => line.replace(/^> ?/, ""))
        .join("\n");
      const head = title.trim() ? `:::${type}[${title.trim()}]` : `:::${type}`;
      const out = `${head}\n${inner}\n:::\n`;
      rewrites.push([out, whole]);
      return out;
    },
  );
}

// Maps rendered text back to Lydie Markdown: every recorded substitution is undone where its
// rendered form is still intact. Edited links stay in their rendered (standard Markdown) form.
//
// A substitution is undone only when its rendered form occurs exactly as often as it was made
// (an unresolved link renders as its bare label, which may also appear as ordinary text), and only
// when one source maps to it. Matches are spliced in one pass, longest first, never overlapping.
// Containers (column rows, admonitions) were rewritten before the links in them, so a pass that
// undid both at once would restore a container over its links and miss them, and with them every
// other copy of the same link. Links are restored first, then containers, innermost first.
export function fromSiteMarkdown(text: string, rewrites: ReadonlyArray<[string, string]>): string {
  const isContainer = (source: string) => CONTAINERS.some((kind) => kind.test(source));
  let restored = undo(
    text,
    rewrites.filter(([, source]) => !isContainer(source)),
  );
  for (const kind of CONTAINERS) {
    const containers = rewrites.filter(([, source]) => kind.test(source));
    if (containers.length) restored = undo(restored, containers);
  }
  return restored;
}

function undo(text: string, rewrites: ReadonlyArray<[string, string]>): string {
  const groups = new Map<string, { sources: Set<string>; count: number }>();
  for (const [rendered, source] of rewrites) {
    if (!rendered) continue;
    const group = groups.get(rendered) ?? { sources: new Set(), count: 0 };
    group.sources.add(source);
    group.count++;
    groups.set(rendered, group);
  }
  const taken: Array<{ from: number; to: number; source: string }> = [];
  const overlaps = (from: number, to: number) => taken.some((t) => from < t.to && to > t.from);
  // Code shown on the site is left as it is. A container may start with a code block, so a match
  // at the very start of one is not in it.
  const code = codeRanges(text);
  const inCode = (at: number) => code.some(([from, to]) => at > from && at < to);
  for (const [rendered, group] of [...groups].sort((a, b) => b[0].length - a[0].length)) {
    if (group.sources.size !== 1) continue;
    const positions: number[] = [];
    for (let at = text.indexOf(rendered); at !== -1; at = text.indexOf(rendered, at + 1)) {
      if (!overlaps(at, at + rendered.length) && !inCode(at)) positions.push(at);
    }
    if (positions.length !== group.count) continue;
    const [source] = group.sources;
    for (const at of positions) taken.push({ from: at, to: at + rendered.length, source: source! });
  }
  let out = "";
  let at = 0;
  for (const t of taken.sort((a, b) => a.from - b.from)) {
    out += text.slice(at, t.from) + t.source;
    at = t.to;
  }
  return out + text.slice(at);
}

// --- Markdown → HTML ---------------------------------------------------------------------------

export type HtmlOptions = RenderHelpers & Pick<RenderOptions, "wrapBlock" | "mathDelimiters">;

// Safe HTML (see html.ts): only Lydie's own tags, everything escaped, raw HTML shown as
// text. Wiki links resolve to destination URLs or plain text; attachments to their uploaded URLs.
export function toHtml(markdown: string, options: HtmlOptions): string {
  return renderMarkdown(markdown, {
    resolveLink: (target) => options.resolveLink(target),
    titleOf: (id) => options.titleOf?.(id) ?? null,
    // A web address is the author's (an image already on the site), not an attachment.
    resolveAsset: (src) =>
      attachmentIdIn(src) || (!isWebTarget(src) && looksLikeFile(src))
        ? options.assetUrl(src)
        : undefined,
    blockSeparator: "\n",
    ...(options.wrapBlock ? { wrapBlock: options.wrapBlock } : {}),
    ...(options.mathDelimiters ? { mathDelimiters: true } : {}),
  });
}
