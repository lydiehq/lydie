// Whole lines as an operator takes them (`dd`, `yj`, `V`), the register, and putting it back.
import { Fragment, Slice, TextSelection } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode, Transaction } from "@lydie/plugin-api/editor";

import { blockAt, cellEnd, cellIndex, lineAt, OBJECT } from "./lines.ts";
import type { Block } from "./lines.ts";

export type Register = {
  text: string;
  // What was taken, as the document had it (marks, links, whole blocks). Null for lines of a
  // code block, which are text.
  slice: Slice | null;
  linewise: boolean;
};

export type LineRange =
  // Rows inside one block (some of a code block's lines): text, with one line break.
  | { kind: "text"; from: number; to: number; textFrom: number; textTo: number }
  // Whole blocks. `removable`: false where the document needs them (its only paragraph, a table
  // cell's), so only their text can go.
  | { kind: "blocks"; from: number; to: number; removable: boolean; first: Block; last: Block };

// A node whose only block stays when its lines are deleted, rather than going with them.
const KEEPS = new Set(["tableCell", "tableHeader", "column"]);

export function lineRange(doc: ProseMirrorNode, a: number, b: number): LineRange | null {
  const first = lineAt(doc, Math.min(a, b));
  const last = lineAt(doc, Math.max(a, b));
  if (!first || !last) return null;
  const sameBlock = first.block.pos === last.block.pos;
  const lines = first.block.lines;
  if (sameBlock && !(first.index === 0 && last.index === lines.length - 1)) {
    const after = lines[last.index + 1];
    const before = lines[first.index - 1];
    return {
      kind: "text",
      from: after ? first.from : before!.to,
      to: after ? after.from : last.to,
      textFrom: first.from,
      textTo: last.to,
    };
  }
  const $from = doc.resolve(first.block.start);
  const $to = doc.resolve(last.block.end);
  let depth = sameBlock ? $from.depth - 1 : $from.sharedDepth($to.pos);
  let from = $from.before(depth + 1);
  let to = $to.after(depth + 1);
  let start = $from.index(depth);
  let end = $to.index(depth) + 1;
  // A list whose every item goes, goes too; so does a quote left empty.
  for (;;) {
    const parent = $from.node(depth);
    if (depth === 0 || start > 0 || end < parent.childCount) break;
    if (parent.type.spec.isolating || KEEPS.has(parent.type.name)) break;
    from = $from.before(depth);
    to = $from.after(depth);
    depth--;
    start = $from.index(depth);
    end = start + 1;
  }
  return {
    kind: "blocks",
    from,
    to,
    removable: $from.node(depth).canReplace(start, end),
    first: first.block,
    last: last.block,
  };
}

export function textOf(doc: ProseMirrorNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n", (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : OBJECT,
  );
}

export function yankLines(doc: ProseMirrorNode, range: LineRange): Register {
  if (range.kind === "text") {
    return { text: textOf(doc, range.textFrom, range.textTo), slice: null, linewise: true };
  }
  return {
    text: textOf(doc, range.from, range.to),
    slice: doc.slice(range.from, range.to),
    linewise: true,
  };
}

export function yankChars(doc: ProseMirrorNode, from: number, to: number): Register {
  return { text: textOf(doc, from, to), slice: doc.slice(from, to), linewise: false };
}

// Deletes whole lines; returns where the cursor's line is afterwards.
export function deleteLines(tr: Transaction, range: LineRange): number {
  if (range.kind === "text") {
    tr.delete(range.from, range.to);
    return Math.min(range.textFrom, tr.doc.content.size);
  }
  if (!range.removable) {
    tr.delete(range.first.start, range.last.end);
    return range.first.start;
  }
  tr.delete(range.from, range.to);
  const $at = tr.doc.resolve(Math.min(range.from, tr.doc.content.size));
  const found = TextSelection.findFrom($at, 1, true) ?? TextSelection.findFrom($at, -1, true);
  return found ? found.head : range.from;
}

// Empties whole lines but keeps one to type on (`cc`); returns where that is.
export function clearLines(tr: Transaction, range: LineRange): number {
  if (range.kind === "text") {
    tr.delete(range.textFrom, range.textTo);
    return range.textFrom;
  }
  tr.delete(range.first.start, range.last.end);
  return range.first.start;
}

function paragraphs(doc: ProseMirrorNode, text: string): Slice {
  const { schema } = doc.type;
  const nodes = text
    .split("\n")
    .map((line) => schema.nodes.paragraph!.create(null, line ? schema.text(line) : null));
  return new Slice(Fragment.from(nodes), 0, 0);
}

// Puts a register that is not whole lines at a position; returns the last cell of it.
export function putChars(tr: Transaction, register: Register, at: number): number {
  const block = blockAt(tr.doc, at);
  const code = Boolean(block?.node.type.spec.code);
  if (!code && register.slice) tr.replaceRange(at, at, register.slice);
  else if (!code && register.text.includes("\n")) {
    // Text from outside with line breaks: each line a paragraph, the first and last joined on.
    const lines = paragraphs(tr.doc, register.text).content;
    tr.replaceRange(at, at, new Slice(lines, 1, 1));
  } else tr.insertText(register.text, at);
  return cellBefore(tr.doc, tr.mapping.map(at, 1));
}

// Puts a register of whole lines under (or over) the cursor's line; returns where its first
// line starts, or null when there was nowhere to put it.
export function putLines(
  tr: Transaction,
  register: Register,
  cursor: number,
  before: boolean,
): number | null {
  const doc = tr.doc;
  const line = lineAt(doc, cursor);
  if (!line) return null;
  if (line.block.node.type.spec.code) {
    if (before) tr.insertText(`${register.text}\n`, line.from);
    else tr.insertText(`\n${register.text}`, line.to);
    return before ? line.from : line.to + 1;
  }
  const slice = register.slice ?? paragraphs(doc, register.text);
  // Beside the innermost thing around the cursor that takes it: a list item after a list item,
  // a paragraph after the list.
  const $pos = doc.resolve(line.block.start);
  let at = before ? line.block.pos : line.block.pos + line.block.node.nodeSize;
  let fits = false;
  for (let depth = $pos.depth; depth > 0 && !fits; depth--) {
    const index = $pos.index(depth - 1) + (before ? 0 : 1);
    if (!$pos.node(depth - 1).canReplace(index, index, slice.content)) continue;
    at = before ? $pos.before(depth) : $pos.after(depth);
    fits = slice.openStart === 0 && slice.openEnd === 0;
  }
  if (fits) tr.insert(at, slice.content);
  else tr.replaceRange(at, at, slice);
  const found = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  return found ? found.head : null;
}

// The cell a selection's end is after.
export function cellBefore(doc: ProseMirrorNode, pos: number): number {
  const line = lineAt(doc, pos);
  if (!line) return pos;
  for (const cell of line.cells) if (cell.pos < pos && pos <= cell.pos + cell.size) return cell.pos;
  return Math.min(Math.max(pos, line.from), line.to);
}

export function endOfCell(doc: ProseMirrorNode, pos: number): number {
  const line = lineAt(doc, pos);
  if (!line) return pos;
  return cellEnd(line, cellIndex(line, pos));
}
