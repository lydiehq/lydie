// Bringing editor documents into the form Markdown can represent, and comparing blocks.
import { Fragment, Node } from "prosemirror-model";
import type { Mark } from "prosemirror-model";

import { schema } from "./schema";
import { tableColumnWidths } from "./table-widths";

// A ProseMirror node from any schema with the Lydie names (e.g. the TipTap editor's), or its JSON.
export type DocInput = Node | { type: string; [key: string]: unknown };

type JsonNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
};

// Converts a document into this package's schema. Attributes this schema does not know (e.g. the
// editor's block ids) are dropped; missing ones take their defaults. Unknown node or mark types throw.
export function importDoc(input: DocInput): Node {
  if (input instanceof Node && input.type.schema === schema) return input;
  if (input instanceof Node && input.type.name === "doc" && input.marks.length === 0) {
    const blocks: Node[] = [];
    input.forEach((child) => {
      let block = importedBlocks.get(child);
      if (!block) {
        block = importNode(child.toJSON() as JsonNode);
        importedBlocks.set(child, block);
      }
      blocks.push(block);
    });
    return schema.nodes.doc.create(
      pickAttrs(schema.nodes.doc.spec.attrs ?? {}, input.attrs),
      Fragment.fromArray(blocks),
    );
  }
  const json = (input instanceof Node ? input.toJSON() : input) as JsonNode;
  return importNode(json);
}

// The node `json` stands for, with the items of `before` that are as they were: what is known of those
// is kept. Null for anything but a list.
export function importedOver(before: Node, json: unknown): Node | null {
  const { type, attrs, content, marks } = json as JsonNode;
  if (before.type.name !== type || !LISTS.has(type) || !content || marks?.length) return null;
  const old = before.content.content;
  const isSame = (a: number, b: number) =>
    a >= 0 && a < old.length && isImportOf(old[a]!, content[b]!);
  const by = old.length - content.length;
  let start = 0;
  while (start < content.length && isSame(start, start)) start++;
  let end = content.length;
  while (end > start && end - 1 + by >= start && isSame(end - 1 + by, end - 1)) end--;
  const items = old
    .slice(0, start)
    .concat(content.slice(start, end).map(importNode), old.slice(end + by));
  return before.type.create(
    pickAttrs(before.type.spec.attrs ?? {}, attrs),
    Fragment.fromArray(items),
  );
}

// Whether importing `json` would give `node` again. False also where that is not told at a glance.
function isImportOf(node: Node, json: JsonNode): boolean {
  if (node.type.name !== json.type || node.type === schema.nodes.callout) return false;
  if (node.isText) {
    if (node.text !== json.text) return false;
  } else {
    const content = json.content ?? [];
    if (content.length !== node.childCount) return false;
    for (let index = 0; index < content.length; index++)
      if (!isImportOf(node.child(index), content[index]!)) return false;
  }
  const marks = json.marks ?? [];
  if (marks.length !== node.marks.length) return false;
  if (
    !marks.every(
      ({ type, attrs }, at) =>
        type === node.marks[at]!.type.name && hasAttrs(node.marks[at]!, attrs),
    )
  )
    return false;
  return hasAttrs(node, json.attrs);
}

function hasAttrs({ attrs, type }: Node | Mark, given: Record<string, unknown> | undefined) {
  const specs = (type.spec.attrs ?? {}) as Record<string, { default?: unknown }>;
  for (const name in attrs) {
    const value = given?.[name];
    if (attrs[name] !== (value === undefined ? specs[name]!.default : value)) return false;
  }
  return true;
}

// An editor's document shares the blocks an edit left alone with the one before it, so only the
// changed ones are converted again.
const importedBlocks = new WeakMap<Node, Node>();

function pickAttrs(known: Record<string, unknown>, attrs: Record<string, unknown> | undefined) {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(known)) {
    if (attrs && Object.hasOwn(attrs, key) && attrs[key] !== undefined) out[key] = attrs[key];
  }
  return out;
}

function importNode(json: JsonNode): Node {
  const type = schema.nodes[json.type];
  if (!type) throw new Error(`@lydie/markdown: unknown node type "${json.type}"`);
  const marks = (json.marks ?? []).map((m) => {
    const markType = schema.marks[m.type];
    if (!markType) throw new Error(`@lydie/markdown: unknown mark type "${m.type}"`);
    return markType.create(pickAttrs(markType.spec.attrs ?? {}, m.attrs));
  });
  if (type === schema.nodes.text) return schema.text(json.text ?? "", marks);
  const content = (json.content ?? [])
    .filter((c) => !(c.type === "text" && !c.text))
    .map(importNode);
  const attrs = pickAttrs(type.spec.attrs ?? {}, json.attrs);
  // The editor's callout folds are "open"/"closed"; Markdown writes them as "+"/"-".
  if (type === schema.nodes.callout && typeof attrs.fold === "string") {
    attrs.fold = EDITOR_FOLDS.get(attrs.fold) ?? attrs.fold;
  }
  return type.create(attrs, Fragment.fromArray(content), marks);
}

const EDITOR_FOLDS = new Map([
  ["open", "+"],
  ["closed", "-"],
]);

// The editor's images are blocks, Markdown's inline (LYD-156). An inline node among blocks is
// written as a paragraph of its own, which is what `![](src)` on its own line reads back as.
export function asParagraph(node: Node): Node {
  return schema.nodes.paragraph.create(null, node);
}

// ---------------------------------------------------------------------------------------------

const WS_MARKS = new Set(["bold", "italic", "strike", "highlight"]);

// Rewrites a document into the form its Markdown serialisation parses back to: whitespace that
// Markdown cannot hold (paragraph edges, around line breaks, inside emphasis edges) is removed,
// empty paragraphs that would vanish are dropped, multi-paragraph table cells are joined with line
// breaks.
export function normalizeForMarkdown(doc: Node): Node {
  if (doc.type !== schema.nodes.doc) return normalizeNode(doc, null);
  const children: Node[] = [];
  doc.forEach((child) => {
    let block = normalizedBlocks.get(child);
    if (!block) {
      block = child.isInline
        ? normalizeTextblock(asParagraph(child), doc)
        : normalizeNode(child, doc);
      normalizedBlocks.set(child, block);
    }
    if (block.type !== schema.nodes.paragraph || block.childCount > 0) children.push(block);
  });
  if (!children.length) children.push(schema.nodes.paragraph.create());
  return doc.type.create(doc.attrs, Fragment.fromArray(children), doc.marks);
}

// A top-level block's normal form depends on the block alone. Documents share the blocks an edit
// left alone (the editor's, and a save's parse with its original), so the next save normalises,
// and fingerprints, only what changed.
const normalizedBlocks = new WeakMap<Node, Node>();

// Of an item too, whatever list it is in: a page may be one long list.
function normalizeNode(node: Node, parent: Node | null): Node {
  const isItem = node.type === schema.nodes.listItem || node.type === schema.nodes.taskItem;
  if (!isItem) return normalForm(node, parent);
  let normal = normalizedBlocks.get(node);
  if (!normal) normalizedBlocks.set(node, (normal = normalForm(node, parent)));
  return normal;
}

function normalForm(node: Node, parent: Node | null): Node {
  if (node.isTextblock) return normalizeTextblock(node, parent);
  if (node.isLeaf) return node;
  if (node.type === schema.nodes.tableCell || node.type === schema.nodes.tableHeader) {
    const inline: Node[] = [];
    node.forEach((child, _, i) => {
      if (i > 0 && inline.length) inline.push(schema.nodes.hardBreak.create());
      if (child.isTextblock) child.forEach((c) => inline.push(c));
      else if (child.isInline) inline.push(child);
      else inline.push(schema.text(child.textContent || " "));
    });
    const p = normalizeTextblock(
      schema.nodes.paragraph.create(null, Fragment.fromArray(inline)),
      node,
    );
    return node.type.create(node.attrs, p, node.marks);
  }
  const children: Node[] = [];
  node.forEach((child) =>
    children.push(
      child.isInline ? normalizeTextblock(asParagraph(child), node) : normalizeNode(child, node),
    ),
  );
  const isItem = node.type === schema.nodes.listItem || node.type === schema.nodes.taskItem;
  let kept = children.filter(
    (c, i) => !(c.type === schema.nodes.paragraph && c.childCount === 0) || (isItem && i === 0),
  );
  if (!kept.length) kept = [schema.nodes.paragraph.create()];
  if (isItem && kept[0]!.type !== schema.nodes.paragraph)
    kept.unshift(schema.nodes.paragraph.create());
  const normal = node.type.create(node.attrs, Fragment.fromArray(kept), node.marks);
  return normal.type === schema.nodes.table ? withColumnWidths(normal) : normal;
}

// The file holds one width per column (`table-widths.ts`): every cell of a column gets it.
function withColumnWidths(table: Node): Node {
  const widths = tableColumnWidths(table);
  const rows: Node[] = [];
  table.forEach((row) => {
    const cells: Node[] = [];
    row.forEach((cell, _, c) => {
      const width = widths[c] ?? null;
      const attrs = { ...cell.attrs, colwidth: width === null ? null : [width] };
      cells.push(cell.type.create(attrs, cell.content, cell.marks));
    });
    rows.push(row.type.create(row.attrs, cells, row.marks));
  });
  return table.type.create(table.attrs, rows, table.marks);
}

type Piece = { node: Node; marks: readonly Mark[] };

// A table cell is one line of the file, so its line breaks are written `<br>`.
export const HTML_BREAK = /^<br\s*\/?>$/i;

function isHtmlBreak(node: Node): boolean {
  return node.type === schema.nodes.rawInline && HTML_BREAK.test(node.attrs.source as string);
}

function normalizeTextblock(node: Node, parent: Node | null): Node {
  if (node.type.spec.code) return node.type.create(node.attrs, node.content, node.marks);
  const inTable =
    parent?.type === schema.nodes.tableCell || parent?.type === schema.nodes.tableHeader;
  const isHeading = node.type === schema.nodes.heading;
  let pieces: Piece[] = [];
  node.forEach((child) => {
    if (child.isText) {
      let text = child.text ?? "";
      if (child.marks.some((m) => m.type === schema.marks.code))
        text = text.replace(/\r\n?|\n/g, " ");
      else text = text.replace(/\r\n?/g, "\n");
      if (inTable || (isHeading && (node.attrs.level as number) > 2))
        text = text.replace(/\n/g, " ");
      pieces.push({ node: schema.text(text || " ", child.marks), marks: child.marks });
      if (!text) pieces.pop();
    } else if (inTable && isHtmlBreak(child)) {
      pieces.push({
        node: schema.nodes.hardBreak.create(null, null, child.marks),
        marks: child.marks,
      });
    } else {
      pieces.push({ node: child, marks: child.marks });
    }
  });

  // Whitespace around line breaks and at the block edges.
  const isBreak = (p: Piece | undefined) =>
    !!p && (p.node.type === schema.nodes.hardBreak || (p.node.isText && p.node.text === "\n"));
  pieces = splitText(pieces, /\n/);
  pieces = trimLines(pieces, isBreak);
  // Collapse runs of line breaks, drop breaks at the edges.
  const collapsed: Piece[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    const soft = p.node.isText && p.node.text === "\n";
    if (soft && (isBreak(collapsed[collapsed.length - 1]) || isBreak(pieces[i + 1]))) continue;
    collapsed.push(p);
  }
  pieces = collapsed;
  while (pieces.length && isBreak(pieces[pieces.length - 1])) pieces.pop();
  while (pieces.length && isBreak(pieces[0])) pieces.shift();
  // Whitespace may not sit just inside emphasis delimiters. Outside them it may be at the edge of a line.
  pieces = trimLines(trimMarkEdges(pieces), isBreak);
  return node.type.create(node.attrs, Fragment.fromArray(pieces.map((p) => p.node)), node.marks);
}

// Without the spaces a line begins and ends with, in however many pieces they are.
function trimLines(pieces: Piece[], isBreak: (piece: Piece | undefined) => boolean): Piece[] {
  const trimmed = (from: Piece[], edge: RegExp) => {
    const kept: Piece[] = [];
    for (const piece of from) {
      const isEdge = !kept.length || isBreak(kept.at(-1));
      const isCode = piece.marks.some((m) => m.type === schema.marks.code);
      if (!isEdge || isCode || !piece.node.isText || piece.node.text === "\n") {
        kept.push(piece);
        continue;
      }
      const text = piece.node.text!.replace(edge, "");
      if (text) kept.push({ ...piece, node: schema.text(text, piece.node.marks) });
    }
    return kept.reverse();
  };
  return trimmed(trimmed(pieces, /^[ \t]+/), /[ \t]+$/);
}

function splitText(pieces: Piece[], sep: RegExp): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    if (!p.node.isText || p.marks.some((m) => m.type === schema.marks.code)) {
      out.push(p);
      continue;
    }
    const parts = p.node.text!.split(new RegExp(`(${sep.source})`));
    for (const part of parts)
      if (part) out.push({ node: schema.text(part, p.node.marks), marks: p.node.marks });
  }
  return out;
}

function trimMarkEdges(input: Piece[]): Piece[] {
  let pieces = input;
  for (let guard = 0; guard < 8; guard++) {
    let changed = false;
    const out: Piece[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i]!;
      const isBreak = p.node.type === schema.nodes.hardBreak;
      if ((!p.node.isText && !isBreak) || p.marks.some((m) => m.type === schema.marks.code)) {
        out.push(p);
        continue;
      }
      const prev = pieces[i - 1];
      const next = pieces[i + 1];
      const text = p.node.text ?? "";
      const opening = p.marks.filter(
        (m) => WS_MARKS.has(m.type.name) && !prev?.marks.some((x) => x.eq(m)),
      );
      const closing = p.marks.filter(
        (m) => WS_MARKS.has(m.type.name) && !next?.marks.some((x) => x.eq(m)),
      );
      // A space or a line break is at both edges at once.
      if (isBreak || !text.trim()) {
        const marks = p.marks.filter((m) => !opening.includes(m) && !closing.includes(m));
        if (marks.length < p.marks.length) changed = true;
        out.push({ node: p.node.mark(marks), marks });
        continue;
      }
      const lead = /^\s+/.exec(text)?.[0] ?? "";
      const trail = text.length > lead.length ? (/\s+$/.exec(text)?.[0] ?? "") : "";
      if ((lead && opening.length) || (trail && closing.length)) {
        changed = true;
        const core = text.slice(lead.length, text.length - trail.length);
        const strip = (marks: readonly Mark[], drop: Mark[]) =>
          marks.filter((m) => !drop.some((d) => d.eq(m)));
        if (lead) {
          const marks = opening.length ? strip(p.marks, opening) : p.marks;
          out.push({ node: schema.text(lead, marks), marks });
        }
        if (core) out.push({ node: schema.text(core, p.marks), marks: p.marks });
        if (trail) {
          const marks = closing.length ? strip(p.marks, closing) : p.marks;
          out.push({ node: schema.text(trail, marks), marks });
        }
      } else out.push(p);
    }
    pieces = out;
    if (!changed) break;
  }
  return pieces;
}

// ---------------------------------------------------------------------------------------------

const fpCache = new WeakMap<Node, string>();

// A content fingerprint: equal for nodes that serialise to the same Markdown. A list's is made of its
// items', which most saves have already.
export function fingerprint(node: Node): string {
  let fp = fpCache.get(node);
  if (fp === undefined) {
    fp = LISTS.has(node.type.name) ? listFingerprint(node) : JSON.stringify(node.toJSON());
    fpCache.set(node, fp);
  }
  return fp;
}

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

function listFingerprint(list: Node): string {
  const items = list.content.content.map(fingerprint);
  return `${JSON.stringify(list.type.create(list.attrs, null, list.marks).toJSON())}[${items.join(",")}]`;
}
