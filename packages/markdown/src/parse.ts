// Lydie Markdown → ProseMirror document, plus a source map: for every block that came from the
// source, its [from, to) range and (for containers) the ranges of its children. The source map
// is what makes splice-preserving saves possible.
import type * as M from "mdast";
import type { ContainerDirective } from "mdast-util-directive";
import type { Mark, Node } from "prosemirror-model";

import { bodyLinks } from "./extract";
import type { LinkRef } from "./extract";
import { splitFrontmatter } from "./frontmatter";
import type { Frontmatter, Properties } from "./frontmatter";
import type { Defined } from "./linear";
import { HTML_BREAK } from "./normalize";
import { reparseFromRecent } from "./reparse";
import { schema } from "./schema";
import { parseMdast } from "./syntax";
import { parseTableWidths } from "./table-widths";

// Markdown trivia of the original block, used when an edited block is re-serialised so that it
// keeps the author's style (bullet character, fence, emphasis marker, ...).
export type Hints = {
  em?: "*" | "_";
  strong?: "**" | "__";
  hardBreak?: "\\" | "  ";
  bullet?: "-" | "*" | "+";
  delimiter?: "." | ")";
  check?: "x" | "X";
  fence?: string;
  indented?: boolean;
};

export type Span = {
  from: number;
  to: number;
  // Present only when the node's block children map 1:1 onto source ranges.
  children?: Span[];
  hints?: Hints;
};

export type Fallback = { kind: string; from: number; to: number };

export type ParseResult = {
  source: string;
  doc: Node;
  // null when there is no frontmatter or it is not a YAML mapping (see `frontmatter.error`).
  properties: Properties | null;
  frontmatter: Frontmatter | null;
  // Source map of the document body; `body.children[i]` is the range of `doc.child(i)`.
  body: Span;
  // The dominant line ending, used for newly written lines.
  eol: "\n" | "\r\n" | "\r";
  // Constructs kept verbatim as rawBlock/rawInline, for reporting.
  fallbacks: Fallback[];
};

class Escalate extends Error {
  constructor(readonly kind: string) {
    super(kind);
  }
}

type Ctx = {
  source: string;
  offset: number;
  depth: number;
  fallbacks: Fallback[];
  inTable?: boolean;
};

export function detectEol(source: string): "\n" | "\r\n" | "\r" {
  // Without a JIT a loop over every character of a long text costs more than the rest of a
  // save; counting with native search costs nothing for the usual text, which has no CR.
  if (!source.includes("\r")) return "\n";
  const crlf = occurrences(source, "\r\n");
  const cr = occurrences(source, "\r") - crlf;
  const lf = occurrences(source, "\n") - crlf;
  if (crlf > lf && crlf >= cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

function occurrences(text: string, of: string): number {
  return text.split(of).length - 1;
}

// Results are shared with later parses of the same text: never mutate one.
export function parse(source: string): ParseResult {
  const hit = cached(source);
  if (hit) return hit;
  const near = source.length >= CACHE_MIN_LENGTH ? reparseFromRecent(source) : null;
  return near ?? parseAll(source);
}

// Recent parses by text. A save parses its output to verify it, and that text is parsed again
// right after: the index's `extract`, the next save's `original`, the file bridge's last agreed
// text. A file's body without its frontmatter is kept too, since that is what a document stores
// and the index extracts. Small texts parse in well under a millisecond and are not kept.
const CACHE_MIN_LENGTH = 1024;
const CACHE_SIZE = 6;
// A body is made from the file's parse only when it is asked for.
const recent = new Map<string, ParseResult | (() => ParseResult)>();

// The links in a parse's body, in order, which is all `extract` and `rewriteLinks` need of the
// syntax tree. A parse put together from another (`assemble`) has none when that one's cannot be
// told apart by block.
export const bodyLinksOf = new WeakMap<ParseResult, LinkRef[]>();

// The labels a parse's definitions give a meaning, for reading a part of its text as it reads there; null
// where that takes the whole text.
const definedIn = new WeakMap<ParseResult, Defined | null>();
const NOTHING_DEFINED: Defined = { links: [], footnotes: [] };

export function definitionsOf(parse: ParseResult): Defined | null {
  const known = definedIn.get(parse);
  if (known !== undefined) return known;
  return mayDefine(parse.source, parse.body.from) ? null : NOTHING_DEFINED;
}
export const sameDefinitions = (parse: ParseResult, from: ParseResult) =>
  void definedIn.set(parse, definitionsOf(from));

// Whether a link or footnote definition may start in the text from `from` on: `[label]:` with nothing but
// containers' markers before it on its line. A wiki link before a colon is none.
export function mayDefine(source: string, from = 0): boolean {
  for (let end = source.indexOf("]:", from); end >= 0; end = source.indexOf("]:", end + 1)) {
    if (isEscaped(source, end)) continue;
    // A label is at most 999 characters.
    const least = Math.max(from, end - 1001);
    let at = end - 1;
    while (at >= least && !((source[at] === "[" || source[at] === "]") && !isEscaped(source, at)))
      at--;
    if (at < least || source[at] !== "[" || at === end - 1) continue;
    let line = at;
    while (
      line > from &&
      /[\s>*+\-\d.):]/.test(source[line - 1]!) &&
      !/[\r\n]/.test(source[line - 1]!)
    )
      line--;
    if (line === from || /[\r\n]/.test(source[line - 1]!)) return true;
  }
  return false;
}

function isEscaped(source: string, at: number): boolean {
  let start = at;
  while (start > 0 && source[start - 1] === "\\") start--;
  return (at - start) % 2 === 1;
}

// For benchmarks, which time parsing itself.
export function clearParseCache(): void {
  recent.clear();
}

export function recentTexts(): Iterable<string> {
  return recent.keys();
}

// Parses the whole text, whatever is known of it.
export function parseAll(source: string): ParseResult {
  return finished(parsing(source, PIECE_LENGTH));
}

function finished<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

// `parse` for a thread that others wait for: a long text is read a piece at a time, with `pause`
// awaited in between. `parse` and `extract` of the text after it find the result.
export async function parseInPieces(
  source: string,
  pause: () => Promise<unknown>,
): Promise<ParseResult> {
  const hit = cached(source);
  if (hit) return hit;
  const work = parsing(source, SMALL_PIECE_LENGTH);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    await pause();
  }
}

// micromark takes time that grows with the square of a text's length where it has containers, so a
// long text is parsed in pieces also when nobody waits.
const PIECE_LENGTH = 8 * 1024;
// About 10 ms without a JIT.
const SMALL_PIECE_LENGTH = 512;

function* parsing(source: string, size: number): Generator<void, ParseResult> {
  const frontmatter = splitFrontmatter(source);
  const bodyStart = frontmatter ? frontmatter.to : source.startsWith("\uFEFF") ? 1 : 0;
  const result =
    (yield* parsePieces(source, frontmatter, bodyStart, size)) ??
    readWhole(source, frontmatter, bodyStart);
  recent.delete(source);
  rememberParse(result);
  return result;
}

// A blank line with a line after it that is not indented: where a top-level block may start.
const BLOCK_START = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|\n|\r(?!\n))(?=[^ \t\r\n])/g;
// A block comment reads as text until its end is found, however far on.
const COMMENT_START = /(?:^|[\r\n]) {0,3}%%/;
const LONGEST_PROBE = 1000;

type Piece = { from: number; to: number; probe: number; next: number; run: ParseResult };

// The parse of a long text, put together from parses of parts of it; yields between them. Null for
// a text to be parsed whole: a short one, or one with a definition in a directive.
//
// A part ends where the parse of it together with the line after it says that a top-level block
// starts there. What comes before a block's start is read the same whatever follows it: the parser
// goes from left to right, and only a comment is taken back. Link and footnote definitions count
// for all of the text, but only within lines, never for where blocks are: the parts that may use
// one are read again once all are known.
function* parsePieces(
  source: string,
  frontmatter: Frontmatter | null,
  bodyStart: number,
  size: number,
  elsewhere: Defined = NOTHING_DEFINED,
): Generator<void, ParseResult | null> {
  if (source.length - bodyStart < size * 2) return null;
  const pieces: Piece[] = [];
  const defined: Defined = {
    links: [...elsewhere.links],
    footnotes: [...elsewhere.footnotes],
  };
  const hasSome = source.includes("]:", bodyStart);
  let from = bodyStart;
  let length = size;
  while (from < source.length) {
    const end = pieceEnd(source, from + length);
    const isLast = end === null || COMMENT_START.test(source.slice(from, end.at));
    const to = isLast ? source.length : end.at;
    const probe = isLast ? to : end.probe;
    const tree = parseMdast(source.slice(from, probe));
    let next = tree.children.length;
    if (!isLast) {
      next = tree.children.findIndex((child) => child.position!.start.offset === to - from);
      if (next < 0) {
        // The line belongs to what is before it. Longer each time, so that the text read again
        // stays in proportion.
        length *= 2;
        yield;
        continue;
      }
      tree.children.length = next;
    }
    if (hasSome && !collectDefinitions(tree, defined)) return null;
    pieces.push({ from, to, probe, next, run: fromTree(source.slice(from, to), null, 0, tree) });
    from = to;
    length = size;
    if (from < source.length) yield;
  }
  const mayUse = usesOf(defined);
  for (const piece of pieces) {
    const text = source.slice(piece.from, piece.to);
    if (!mayUse(text)) continue;
    yield;
    const part = source.slice(piece.from, piece.probe);
    const tree = parseMdast(part, undefined, defined);
    tree.children.length = piece.next;
    piece.run = fromTree(text, null, 0, tree);
  }
  const result = joined(source, frontmatter, bodyStart, pieces);
  if (result) definedIn.set(result, defined);
  return result;
}

// False when one is in a directive: micromark reads those last, and text outside does not see them.
function collectDefinitions(node: M.Parent, defined: Defined, inDirective = false): boolean {
  return node.children.every((child) => {
    const isLink = child.type === "definition";
    if (isLink || child.type === "footnoteDefinition") {
      if (inDirective) return false;
      defined[isLink ? "links" : "footnotes"].push(child.identifier.toUpperCase());
    }
    if (!("children" in child)) return true;
    return collectDefinitions(child, defined, inDirective || child.type === "containerDirective");
  });
}

// Above this many, looking for each in every piece costs more than reading the pieces again.
const MOST_LOOKED_FOR = 100;

// Whether a text may refer to one of `defined`. A label may be broken over lines, with a quote's
// marker in between, so only its last word and what may be between it and the bracket are looked for.
function usesOf(defined: Defined): (text: string) => boolean {
  const labels = new Set([...defined.links, ...defined.footnotes]);
  if (labels.size === 0) return () => false;
  const words = [...labels].map((label) => label.slice(label.lastIndexOf(" ") + 1));
  // The parser reads a NUL as U+FFFD.
  if (words.length > MOST_LOOKED_FOR || words.some((word) => word.includes("\uFFFD")))
    return (text) => text.includes("]");
  const escaped = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  const reference = new RegExp(`(?:${escaped.join("|")})[\\t\\n\\r >]*\\]`);
  return (text) => reference.test(text.toLowerCase().toUpperCase());
}

function joined(
  source: string,
  frontmatter: Frontmatter | null,
  bodyStart: number,
  pieces: Piece[],
): ParseResult | null {
  const blocks: Node[] = [];
  const spans: Span[] = [];
  const fallbacks: Fallback[] = [];
  const links: LinkRef[] = [];
  for (const { from, run } of pieces) {
    for (const link of bodyLinksOf.get(run)!) {
      const block = link.block < 0 ? -1 : blocks.length + link.block;
      links.push({ ...link, from: link.from + from, to: link.to + from, block });
    }
    for (const f of run.fallbacks) fallbacks.push({ ...f, from: f.from + from, to: f.to + from });
    if (run.body.children) {
      run.doc.forEach((child) => void blocks.push(child));
      for (const span of run.body.children) spans.push(shiftSpan(span, from));
    }
  }
  if (blocks.length === 0) return null;
  const result: ParseResult = {
    source,
    doc: schema.nodes.doc.create(null, blocks),
    properties: frontmatter ? frontmatter.properties : null,
    frontmatter,
    body: { from: bodyStart, to: source.length, children: spans },
    eol: detectEol(source),
    fallbacks,
  };
  bodyLinksOf.set(result, links);
  return result;
}

// The first place at or after `from` where a block may start, and the end of its line.
function pieceEnd(source: string, from: number): { at: number; probe: number } | null {
  BLOCK_START.lastIndex = from;
  while (BLOCK_START.test(source)) {
    const at = BLOCK_START.lastIndex;
    const line = source.slice(at, at + LONGEST_PROBE).search(/[\r\n]/);
    if (line >= 0) return { at, probe: at + line };
  }
  return null;
}

// A cache entry, made the most recent.
export function cached(source: string): ParseResult | null {
  const hit = recent.get(source);
  if (!hit) return null;
  const result = typeof hit === "function" ? hit() : hit;
  recent.delete(source);
  recent.set(source, result);
  return result;
}

// Keeps a parse for later reads of its text, and of its body alone: that reads the same, unless
// its own start reads as a BOM or frontmatter.
export function rememberParse(result: ParseResult): void {
  const { source } = result;
  const bodyStart = result.body.from;
  if (source.length >= CACHE_MIN_LENGTH && !recent.has(source)) remember(source, result);
  const body = source.slice(bodyStart);
  if (
    bodyStart > 0 &&
    body.length >= CACHE_MIN_LENGTH &&
    !body.startsWith("\uFEFF") &&
    !splitFrontmatter(body) &&
    !recent.has(body)
  ) {
    remember(body, () => {
      const alone: ParseResult = {
        source: body,
        doc: result.doc,
        properties: null,
        frontmatter: null,
        body: shiftSpan(result.body, -bodyStart),
        eol: detectEol(body),
        fallbacks: result.fallbacks.map((f) => ({
          ...f,
          from: f.from - bodyStart,
          to: f.to - bodyStart,
        })),
      };
      sameDefinitions(alone, result);
      const links = bodyLinksOf.get(result);
      if (links) {
        bodyLinksOf.set(
          alone,
          links.map((l) => ({ ...l, from: l.from - bodyStart, to: l.to - bodyStart })),
        );
      }
      return alone;
    });
  }
}

export function shiftSpan(span: Span, by: number): Span {
  if (by === 0) return span;
  const out: Span = { from: span.from + by, to: span.to + by };
  if (span.children) out.children = span.children.map((c) => shiftSpan(c, by));
  if (span.hints) out.hints = span.hints;
  return out;
}

// A body on its own, as `parse` would read it after frontmatter: nothing at its start is taken
// for a BOM or frontmatter. Not cached (a part of a document, to verify it). `defined`: what the rest of
// the document defines.
export function parseFragment(text: string, defined?: Defined): ParseResult {
  return (
    finished(parsePieces(text, null, 0, PIECE_LENGTH, defined)) ??
    fromTree(text, null, 0, parseMdast(text, undefined, defined))
  );
}

// The same in one go, which `parsePieces` must agree with.
export function parseWhole(text: string): ParseResult {
  return readWhole(text, null, 0);
}

function readWhole(source: string, frontmatter: Frontmatter | null, bodyStart: number) {
  const tree = parseMdast(source.slice(bodyStart));
  const defined: Defined = { links: [], footnotes: [] };
  const isKnown = collectDefinitions(tree, defined);
  const result = fromTree(source, frontmatter, bodyStart, tree);
  definedIn.set(result, isKnown ? defined : null);
  return result;
}

function remember(source: string, parsed: ParseResult | (() => ParseResult)) {
  recent.set(source, parsed);
  while (recent.size > CACHE_SIZE) recent.delete(recent.keys().next().value!);
}

// The document and source map of `source` from its body's mdast tree
// (`parseMdast(source.slice(bodyStart))`).
function fromTree(
  source: string,
  frontmatter: Frontmatter | null,
  bodyStart: number,
  tree: M.Root,
): ParseResult {
  const ctx: Ctx = { source, offset: bodyStart, depth: 0, fallbacks: [] };
  const blocks: Node[] = [];
  const spans: Span[] = [];
  for (const child of tree.children) {
    const from = start(ctx, child);
    const to = end(ctx, child);
    try {
      const out = convertBlock(ctx, child);
      for (const [node, span] of out) {
        blocks.push(node);
        spans.push(withIndent(source, bodyStart, clampSpan(source, span, spans[spans.length - 1])));
      }
    } catch (e) {
      if (!(e instanceof Escalate)) throw e;
      const span = clampSpan(source, { from, to }, spans[spans.length - 1]);
      ctx.fallbacks.push({ kind: e.kind, from: span.from, to: span.to });
      blocks.push(
        schema.nodes.rawBlock.create({ source: normalizeEol(source.slice(span.from, span.to)) }),
      );
      spans.push(span);
    }
  }
  const empty = blocks.length === 0;
  const doc = schema.nodes.doc.create(null, empty ? [schema.nodes.paragraph.create()] : blocks);
  const result: ParseResult = {
    source,
    doc,
    properties: frontmatter ? frontmatter.properties : null,
    frontmatter,
    body: empty
      ? { from: bodyStart, to: source.length }
      : { from: bodyStart, to: source.length, children: spans },
    eol: detectEol(source),
    fallbacks: ctx.fallbacks,
  };
  bodyLinksOf.set(result, bodyLinks(result, tree));
  return result;
}

// A top-level block indented by up to three spaces owns that indentation, so a re-serialised block
// (e.g. a fence, whose indentation decides how much is stripped from its content) replaces it too.
function withIndent(source: string, bodyStart: number, span: Span): Span {
  let from = span.from;
  while (from > bodyStart && (source[from - 1] === " " || source[from - 1] === "\t")) from--;
  if (from > bodyStart && source[from - 1] !== "\n" && source[from - 1] !== "\r") return span;
  return from === span.from ? span : { ...span, from };
}

// mdast gives a setext heading or paragraph that began with link definitions the position of the
// whole paragraph, overlapping the definitions. Spans must not overlap, so start after the previous.
function clampSpan(source: string, span: Span, prev: Span | undefined): Span {
  if (!prev || span.from >= prev.to) return span;
  let from = prev.to;
  while (from < span.to && /\s/.test(source[from]!)) from++;
  return { ...span, from };
}

function start(ctx: Ctx, node: M.Node): number {
  return ctx.offset + (node.position?.start.offset ?? 0);
}
function end(ctx: Ctx, node: M.Node): number {
  return ctx.offset + (node.position?.end.offset ?? 0);
}

type Out = Array<[Node, Span]>;

function raw(ctx: Ctx, node: M.Node, kind: string, value?: string): Out {
  const from = start(ctx, node);
  let to = end(ctx, node);
  // Some blocks (HTML at end of input) end after their line ending; leave that to the gap.
  while (to > from && (ctx.source[to - 1] === "\n" || ctx.source[to - 1] === "\r")) to--;
  if (value !== undefined) value = value.replace(/(\r\n|\n|\r)+$/, "");
  let source = value;
  if (source === undefined) {
    source = ctx.source.slice(from, to);
    // A nested slice still contains its container prefixes on later lines.
    if (ctx.depth > 0 && /[\r\n]/.test(source)) throw new Escalate(kind);
  }
  ctx.fallbacks.push({ kind, from, to });
  return [[schema.nodes.rawBlock.create({ source: normalizeEol(source) }), { from, to }]];
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function convertBlock(ctx: Ctx, node: M.RootContent): Out {
  const from = start(ctx, node);
  const to = end(ctx, node);
  switch (node.type) {
    case "paragraph": {
      const embeds = embedParagraph(ctx, node);
      if (embeds) return embeds;
      return [
        [
          schema.nodes.paragraph.create(null, inlines(ctx, node.children)),
          { from, to, hints: inlineHints(ctx, node) },
        ],
      ];
    }
    case "heading":
      return [
        [
          schema.nodes.heading.create({ level: node.depth }, inlines(ctx, node.children)),
          { from, to, hints: inlineHints(ctx, node) },
        ],
      ];
    case "thematicBreak":
      return [[schema.nodes.horizontalRule.create(), { from, to }]];
    case "code": {
      const fence = /^(`{3,}|~{3,})/.exec(ctx.source.slice(from, to));
      const language = node.lang ? (node.meta ? `${node.lang} ${node.meta}` : node.lang) : null;
      const text = normalizeEol(node.value);
      return [
        [
          schema.nodes.codeBlock.create({ language }, text ? schema.text(text) : null),
          { from, to, hints: fence ? { fence: fence[1] } : { indented: true } },
        ],
      ];
    }
    case "math": {
      if (node.meta) return raw(ctx, node, "math-meta");
      const text = normalizeEol(node.value);
      return [[schema.nodes.mathBlock.create(null, text ? schema.text(text) : null), { from, to }]];
    }
    case "html":
      return raw(ctx, node, "html", ctx.depth > 0 ? node.value : undefined);
    case "lydieCommentBlock":
      return raw(ctx, node, "comment", ctx.depth > 0 ? node.value : undefined);
    case "definition":
      return raw(ctx, node, "definition");
    case "blockquote":
      return blockquote(ctx, node);
    case "list":
      return list(ctx, node);
    case "table":
      return table(ctx, node);
    case "footnoteDefinition": {
      const [children, spans] = blockChildren(ctx, node.children);
      return [
        [
          schema.nodes.footnoteDefinition.create(
            { label: node.label ?? node.identifier },
            children,
          ),
          spans ? { from, to, children: spans } : { from, to },
        ],
      ];
    }
    case "containerDirective": {
      if (node.children[0]?.data && "directiveLabel" in node.children[0].data) {
        return raw(ctx, node, "directive-label");
      }
      const layout = columnLayout(ctx, node, from, to) ?? sizedTable(ctx, node, from, to);
      if (layout) return layout;
      const [children, spans] = blockChildren(ctx, node.children);
      return [
        [
          schema.nodes.directive.create(
            { name: node.name, attrs: { ...node.attributes } },
            children,
          ),
          spans ? { from, to, children: spans } : { from, to },
        ],
      ];
    }
    default:
      return raw(ctx, node, node.type);
  }
}

// Converts nested block children. Returns spans only if they map 1:1 onto the nodes.
function blockChildren(ctx: Ctx, nodes: M.RootContent[]): [Node[], Span[] | undefined] {
  ctx.depth++;
  try {
    const children: Node[] = [];
    const spans: Span[] = [];
    for (const child of nodes) {
      for (const [n, s] of convertBlock(ctx, child)) {
        children.push(n);
        spans.push(clampSpan(ctx.source, s, spans[spans.length - 1]));
      }
    }
    if (children.length === 0) return [[schema.nodes.paragraph.create()], undefined];
    return [children, spans];
  } finally {
    ctx.depth--;
  }
}

const COLUMN_WIDTH = /^(\d{1,3}(?:\.\d+)?)%$/;

// `::::columns` whose children are all `:::column{width="40%"}` (width optional) is a column
// layout. Anything else (other attributes, a label, other children) stays a plain directive, so
// nothing the file says is lost.
function columnLayout(ctx: Ctx, node: ContainerDirective, from: number, to: number): Out | null {
  if (node.name !== "columns" || Object.keys(node.attributes ?? {}).length > 0) return null;
  const columns: ContainerDirective[] = [];
  for (const child of node.children) {
    if (child.type !== "containerDirective" || child.name !== "column") return null;
    if (child.children[0]?.data && "directiveLabel" in child.children[0].data) return null;
    const attrs = Object.entries(child.attributes ?? {});
    if (attrs.some(([key, value]) => key !== "width" || !COLUMN_WIDTH.test(value ?? ""))) {
      return null;
    }
    columns.push(child);
  }
  if (!columns.length) return null;
  ctx.depth++;
  try {
    const nodes: Node[] = [];
    const spans: Span[] = [];
    for (const column of columns) {
      const [children, childSpans] = blockChildren(ctx, column.children);
      const width = COLUMN_WIDTH.exec(column.attributes?.width ?? "")?.[1];
      nodes.push(schema.nodes.column.create({ width: width ? Number(width) : null }, children));
      const span: Span = { from: start(ctx, column), to: end(ctx, column) };
      if (childSpans) span.children = childSpans;
      spans.push(clampSpan(ctx.source, span, spans[spans.length - 1]));
    }
    return [[schema.nodes.columnList.create(null, nodes), { from, to, children: spans }]];
  } finally {
    ctx.depth--;
  }
}

// `:::table{widths="160 auto"}` around a table alone is that table with its column widths
// (`table-widths.ts`). Any other shape stays a plain directive.
function sizedTable(ctx: Ctx, node: ContainerDirective, from: number, to: number): Out | null {
  const inner = node.children[0];
  if (node.name !== "table" || node.children.length !== 1 || inner?.type !== "table") return null;
  const attrs = Object.entries(node.attributes ?? {});
  if (attrs.length !== 1 || attrs[0]![0] !== "widths") return null;
  const widths = parseTableWidths(attrs[0]![1] ?? "", inner.children[0]?.children.length ?? 0);
  if (!widths) return null;
  const [[sized, span]] = table(ctx, inner, widths) as [[Node, Span]];
  return [[sized, { from, to, hints: span.hints }]];
}

// A paragraph made only of `![[embeds]]` separated by whitespace becomes embed blocks.
function embedParagraph(ctx: Ctx, node: M.Paragraph): Out | null {
  const embeds = node.children.filter((c) => c.type !== "text" || c.value.trim() !== "");
  if (!embeds.length || !embeds.every((c) => c.type === "lydieWikiLink" && c.embed)) return null;
  return embeds.map((c) => {
    const attrs = parseWikiTarget((c as M.RootContentMap["lydieWikiLink"]).value);
    return [schema.nodes.embed.create(attrs), { from: start(ctx, c), to: end(ctx, c) }];
  });
}

export type WikiTarget = {
  target: string;
  heading: string | null;
  blockId: string | null;
  alias: string | null;
};

// Splits the text between `[[` and `]]`: `target#heading|alias`, `target#^block|alias`.
// `\|` (used inside tables) also separates the alias.
export function parseWikiTarget(value: string): WikiTarget {
  let link = value;
  let alias: string | null = null;
  const pipe = /\\?\|/.exec(value);
  if (pipe) {
    link = value.slice(0, pipe.index);
    alias = value.slice(pipe.index + pipe[0].length);
  }
  let heading: string | null = null;
  let blockId: string | null = null;
  const hash = link.indexOf("#");
  let target = link;
  if (hash !== -1) {
    target = link.slice(0, hash);
    const rest = link.slice(hash + 1);
    if (rest.startsWith("^")) blockId = rest.slice(1);
    else heading = rest;
  }
  return { target, heading, blockId, alias };
}

const CALLOUT = /^\[!([^\]\s]+)\]([+-]?)(?:[ \t]+(.*?))?[ \t]*$/;

function blockquote(ctx: Ctx, node: M.Blockquote): Out {
  const from = start(ctx, node);
  const to = end(ctx, node);
  const first = node.children[0];
  if (first?.type === "paragraph") {
    const pStart = start(ctx, first);
    const lineEnd = ctx.source.slice(pStart, end(ctx, first)).search(/\r\n|\n|\r/);
    const header = ctx.source.slice(pStart, lineEnd === -1 ? end(ctx, first) : pStart + lineEnd);
    const m = CALLOUT.exec(header);
    if (m) {
      const callout = calloutBody(ctx, first, pStart + (lineEnd === -1 ? header.length : lineEnd));
      if (callout) {
        const rest = node.children.slice(1);
        let [children, spans] = blockChildren(ctx, rest);
        if (callout.paragraph) {
          const first = callout.paragraph;
          if (rest.length === 0) {
            children = first.map((x) => x[0]);
            spans = first.map((x) => x[1]);
          } else {
            children = [...first.map((x) => x[0]), ...children];
            spans = spans ? [...first.map((x) => x[1]), ...spans] : undefined;
          }
        }
        const attrs = { kind: m[1], fold: m[2] || null, title: m[3] || null };
        return [
          [
            schema.nodes.callout.create(attrs, children),
            spans ? { from, to, children: spans } : { from, to },
          ],
        ];
      }
    }
  }
  const [children, spans] = blockChildren(ctx, node.children);
  return [
    [
      schema.nodes.blockquote.create(null, children),
      spans ? { from, to, children: spans } : { from, to },
    ],
  ];
}

// Splits a callout's first paragraph after its header line. Returns null if an inline construct
// spans the header's line ending (then the blockquote stays a plain blockquote).
function calloutBody(
  ctx: Ctx,
  paragraph: M.Paragraph,
  headerEnd: number,
): { paragraph: Out | null } | null {
  const rest: M.PhrasingContent[] = [];
  let found = false;
  for (const child of paragraph.children) {
    if (found) {
      rest.push(child);
      continue;
    }
    const cEnd = end(ctx, child);
    if (cEnd <= headerEnd) continue;
    if (child.type === "break" && start(ctx, child) <= headerEnd) {
      found = true;
      continue;
    }
    if (child.type !== "text" || start(ctx, child) > headerEnd) {
      if (start(ctx, child) >= headerEnd) {
        found = true;
        rest.push(child);
        continue;
      }
      return null;
    }
    const nl = child.value.search(/\r\n|\n|\r/);
    if (nl === -1) return null;
    const after = child.value.slice(nl).replace(/^(\r\n|\n|\r)/, "");
    found = true;
    if (after) rest.push({ ...child, value: after });
  }
  if (!rest.length) return { paragraph: null };
  // Skip the next line's prefix (`>` markers and whitespace) to find where the body starts.
  let bodyFrom = headerEnd;
  const nl = /^(\r\n|\n|\r)/.exec(ctx.source.slice(bodyFrom));
  if (nl) bodyFrom += nl[0].length;
  const prefix = /^[ \t]*(?:>[ \t]?)*[ \t]*/.exec(ctx.source.slice(bodyFrom, end(ctx, paragraph)));
  bodyFrom += prefix ? prefix[0].length : 0;
  const embeds = embedParagraph(ctx, { ...paragraph, children: rest });
  if (embeds) return { paragraph: embeds };
  ctx.depth++;
  try {
    const p = schema.nodes.paragraph.create(null, inlines(ctx, rest));
    const span = { from: bodyFrom, to: end(ctx, paragraph), hints: inlineHints(ctx, paragraph) };
    return { paragraph: [[p, span]] };
  } finally {
    ctx.depth--;
  }
}

function list(ctx: Ctx, node: M.List): Out {
  const from = start(ctx, node);
  const to = end(ctx, node);
  const items = node.children;
  const allTasks = !node.ordered && items.every((i) => i.checked === true || i.checked === false);
  const hints: Hints = {};
  const markerText = ctx.source.slice(from, to);
  const marker = /^([-*+]|\d{1,9}([.)]))/.exec(markerText);
  if (marker) {
    if (marker[2]) hints.delimiter = marker[2] as "." | ")";
    else hints.bullet = marker[1] as "-" | "*" | "+";
  }
  const nodes: Node[] = [];
  const spans: Span[] = [];
  ctx.depth++;
  try {
    for (const item of items) {
      const iFrom = start(ctx, item);
      const iTo = end(ctx, item);
      const itemSource = ctx.source.slice(iFrom, iTo);
      const check = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\]/.exec(itemSource);
      if (check?.[1] && check[1] !== " ") hints.check = check[1] as "x" | "X";
      if (item.children.length && item.children[0]!.type !== "paragraph")
        throw new Escalate("list-item-start");
      let [children, childSpans] = blockChildren(ctx, item.children);
      if (!allTasks && item.checked !== null && item.checked !== undefined && children[0]) {
        // A checkbox in a list that is not entirely a task list stays verbatim at the start of the item.
        const box = /\[[ xX]\][ \t]?/.exec(itemSource.slice(check ? check.index : 0));
        if (!box) throw new Escalate("task-checkbox");
        const first = children[0];
        const rawBox = schema.nodes.rawInline.create({ source: box[0] });
        children = [
          first.type.create(first.attrs, [rawBox, ...contentArray(first)]),
          ...children.slice(1),
        ];
        ctx.fallbacks.push({ kind: "mixed-task-list-checkbox", from: iFrom, to: iTo });
        // The first child's range no longer covers the checkbox, so the item is re-serialised whole.
        childSpans = undefined;
      }
      const type = allTasks ? schema.nodes.taskItem : schema.nodes.listItem;
      const attrs = allTasks ? { checked: item.checked === true } : null;
      nodes.push(type.create(attrs, children));
      spans.push(
        childSpans ? { from: iFrom, to: iTo, children: childSpans } : { from: iFrom, to: iTo },
      );
    }
  } finally {
    ctx.depth--;
  }
  const listType = allTasks
    ? schema.nodes.taskList
    : node.ordered
      ? schema.nodes.orderedList
      : schema.nodes.bulletList;
  const attrs = node.ordered ? { start: node.start ?? 1 } : null;
  return [[listType.create(attrs, nodes), { from, to, children: spans, hints }]];
}

function contentArray(node: Node): Node[] {
  const out: Node[] = [];
  node.forEach((c) => out.push(c));
  return out;
}

function table(ctx: Ctx, node: M.Table, widths: readonly (number | null)[] = []): Out {
  const from = start(ctx, node);
  const to = end(ctx, node);
  const align = node.align ?? [];
  ctx.depth++;
  ctx.inTable = true;
  try {
    const rows = node.children.map((row, r) =>
      schema.nodes.tableRow.create(
        null,
        row.children.map((cell, c) =>
          (r === 0 ? schema.nodes.tableHeader : schema.nodes.tableCell).create(
            { align: align[c] ?? null, colwidth: widths[c] ? [widths[c]] : null },
            schema.nodes.paragraph.create(null, inlines(ctx, cell.children)),
          ),
        ),
      ),
    );
    return [[schema.nodes.table.create(null, rows), { from, to, hints: inlineHints(ctx, node) }]];
  } finally {
    ctx.depth--;
    ctx.inTable = false;
  }
}

function inlines(ctx: Ctx, nodes: M.PhrasingContent[]): Node[] {
  const out: Node[] = [];
  for (const n of nodes) inline(ctx, n, [], out);
  return out;
}

function rawInline(
  ctx: Ctx,
  node: M.Node,
  kind: string,
  marks: readonly Mark[],
  out: Node[],
  value?: string,
) {
  const from = start(ctx, node);
  const to = end(ctx, node);
  let source = value;
  if (source === undefined) {
    source = ctx.source.slice(from, to);
    if (ctx.depth > 0 && /[\r\n]/.test(source)) throw new Escalate(kind);
  }
  ctx.fallbacks.push({ kind, from, to });
  out.push(schema.nodes.rawInline.create({ source: normalizeEol(source) }, null, marks));
}

function inline(ctx: Ctx, node: M.PhrasingContent, marks: readonly Mark[], out: Node[]): void {
  const m = schema.marks;
  const withMark = (mark: Mark, children: M.PhrasingContent[]) => {
    const next = mark.addToSet(marks);
    for (const c of children) inline(ctx, c, next, out);
  };
  switch (node.type) {
    case "text": {
      const text = normalizeEol(node.value);
      if (text) out.push(schema.text(text, marks));
      return;
    }
    case "emphasis":
      return withMark(m.italic.create(), node.children);
    case "strong":
      return withMark(m.bold.create(), node.children);
    case "delete":
      return withMark(m.strike.create(), node.children);
    case "lydieHighlight":
      return withMark(m.highlight.create(), node.children);
    case "link":
      return withMark(m.link.create({ href: node.url, title: node.title ?? null }), node.children);
    case "inlineCode": {
      const text = node.value.replace(/\r\n?|\n/g, " ");
      if (!text) return rawInline(ctx, node, "empty-code", marks, out);
      out.push(schema.text(text, m.code.create().addToSet(marks)));
      return;
    }
    case "break":
      out.push(schema.nodes.hardBreak.create(null, null, marks));
      return;
    case "image":
      out.push(
        schema.nodes.image.create(
          { src: node.url, alt: node.alt ?? null, title: node.title ?? null },
          null,
          marks,
        ),
      );
      return;
    case "footnoteReference":
      out.push(
        schema.nodes.footnoteReference.create(
          { label: node.label ?? node.identifier },
          null,
          marks,
        ),
      );
      return;
    case "lydieWikiLink":
      if (node.embed) return rawInline(ctx, node, "inline-embed", marks, out, `![[${node.value}]]`);
      out.push(schema.nodes.wikiLink.create(parseWikiTarget(node.value), null, marks));
      return;
    case "lydieMathText":
      if (node.dollars !== 1)
        return rawInline(ctx, node, "display-math-inline", marks, out, `$$${node.value}$$`);
      out.push(schema.nodes.mathInline.create(null, schema.text(node.value), marks));
      return;
    case "lydieComment":
      return rawInline(ctx, node, "comment", marks, out, normalizeEol(node.value));
    case "html":
      if (ctx.inTable && HTML_BREAK.test(node.value)) {
        out.push(schema.nodes.hardBreak.create(null, null, marks));
        return;
      }
      return rawInline(ctx, node, "html", marks, out, node.value);
    default:
      return rawInline(ctx, node, node.type, marks, out);
  }
}

function inlineHints(ctx: Ctx, node: M.Parent): Hints {
  const hints: Hints = {};
  const visit = (n: M.Node) => {
    if (n.type === "emphasis" && !hints.em) {
      const c = ctx.source[start(ctx, n)];
      if (c === "*" || c === "_") hints.em = c;
    } else if (n.type === "strong" && !hints.strong) {
      const c = ctx.source[start(ctx, n)];
      if (c === "*" || c === "_") hints.strong = c === "*" ? "**" : "__";
    } else if (n.type === "break" && !hints.hardBreak) {
      hints.hardBreak = ctx.source[start(ctx, n)] === "\\" ? "\\" : "  ";
    }
    if ("children" in n) for (const c of (n as M.Parent).children) visit(c);
  };
  for (const c of node.children) visit(c);
  return hints;
}
