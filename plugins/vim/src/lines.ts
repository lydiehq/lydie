// What Vim calls lines and characters, in a document of blocks. A line is a textblock, or one
// row of it where it holds line breaks (a code block's newlines, a paragraph's hard breaks). A
// cell is one thing the cursor can sit on: a character, or an inline node such as a page link.
import { TextSelection } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

// Stands in for an inline node among a line's characters.
export const OBJECT = "￼";

export type Cell = { pos: number; size: number; ch: string };

export type Line = {
  // The line's text is between these; a line break sits between `to` and the next line's `from`.
  from: number;
  to: number;
  cells: Cell[];
  index: number;
  block: Block;
};

export type Block = {
  // Before the textblock; its content is start..end.
  pos: number;
  start: number;
  end: number;
  node: ProseMirrorNode;
  lines: Line[];
};

// The textblock around a position, null where there is none (a selected image, a table's edge).
export function blockAt(doc: ProseMirrorNode, pos: number): Block | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.isTextblock) return buildBlock(node, $pos.before(depth));
  }
  return null;
}

function buildBlock(node: ProseMirrorNode, pos: number): Block {
  const start = pos + 1;
  const block: Block = { pos, start, end: start + node.content.size, node, lines: [] };
  let from = start;
  let cells: Cell[] = [];
  const close = (to: number, next: number) => {
    block.lines.push({ from, to, cells, index: block.lines.length, block });
    from = next;
    cells = [];
  };
  node.forEach((child, offset) => {
    const at = start + offset;
    if (child.isText) {
      const text = child.text ?? "";
      for (let i = 0; i < text.length;) {
        const size = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
        const ch = text.slice(i, i + size);
        if (ch === "\n") close(at + i, at + i + 1);
        else cells.push({ pos: at + i, size, ch });
        i += size;
      }
    } else if (child.type.name === "hardBreak") {
      close(at, at + child.nodeSize);
    } else {
      cells.push({ pos: at, size: child.nodeSize, ch: OBJECT });
    }
  });
  close(block.end, block.end);
  return block;
}

export function lineAt(doc: ProseMirrorNode, pos: number): Line | null {
  const block = blockAt(doc, pos);
  if (!block) return null;
  return lineIn(block, pos);
}

export function lineIn(block: Block, pos: number): Line {
  for (const line of block.lines) if (pos <= line.to) return line;
  return block.lines[block.lines.length - 1]!;
}

// The textblock after or before one, through lists, tables and columns, past what holds no text.
export function adjacentBlock(doc: ProseMirrorNode, block: Block, dir: 1 | -1): Block | null {
  const from = doc.resolve(dir > 0 ? block.pos + block.node.nodeSize : block.pos);
  const found = TextSelection.findFrom(from, dir, true);
  if (!found) return null;
  const next = blockAt(doc, found.head);
  return next && next.pos !== block.pos ? next : null;
}

export function adjacentLine(doc: ProseMirrorNode, line: Line, dir: 1 | -1): Line | null {
  const inBlock = line.block.lines[line.index + dir];
  if (inBlock) return inBlock;
  const block = adjacentBlock(doc, line.block, dir);
  if (!block) return null;
  return dir > 0 ? block.lines[0]! : block.lines[block.lines.length - 1]!;
}

// The index of the cell at a position; `cells.length` past the last one.
export function cellIndex(line: Line, pos: number): number {
  const { cells } = line;
  for (let i = 0; i < cells.length; i++) if (pos < cells[i]!.pos + cells[i]!.size) return i;
  return cells.length;
}

// Where the cursor is when the caret is at `pos`: on a cell, never after the last one.
export function cursorIndex(line: Line, pos: number): number {
  return Math.max(0, Math.min(cellIndex(line, pos), line.cells.length - 1));
}

// The position of cell `i`: the line's end past the last cell, its start when it is empty.
export function cellPos(line: Line, i: number): number {
  if (i >= line.cells.length) return line.to;
  return line.cells[Math.max(0, i)]?.pos ?? line.from;
}

export function cellEnd(line: Line, i: number): number {
  const cell = line.cells[i];
  return cell ? cell.pos + cell.size : line.to;
}

export function firstNonBlank(line: Line): number {
  const i = line.cells.findIndex((cell) => !isSpace(cell.ch));
  return cellPos(line, i < 0 ? Math.max(0, line.cells.length - 1) : i);
}

export function lineText(line: Line): string {
  return line.cells.map((cell) => cell.ch).join("");
}

// One character as a key names it: a letter, or an emoji's two code units.
export function isChar(key: string): boolean {
  return key.length === 1 || (key.length === 2 && (key.codePointAt(0) ?? 0) > 0xffff);
}

export function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === " ";
}

// The caret position as a cursor position: on the nearest cell of its line.
export function snap(doc: ProseMirrorNode, pos: number): number {
  const line = lineAt(doc, pos);
  if (!line) return pos;
  return cellPos(line, cursorIndex(line, pos));
}

export function firstLine(doc: ProseMirrorNode): Line | null {
  const found = TextSelection.findFrom(doc.resolve(0), 1, true);
  return found ? lineAt(doc, found.head) : null;
}

export function lastLine(doc: ProseMirrorNode): Line | null {
  const found = TextSelection.findFrom(doc.resolve(doc.content.size), -1, true);
  return found ? lineAt(doc, found.head) : null;
}
