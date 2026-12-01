// Vim's motions and text objects over lines and cells (lines.ts). Pure: a document and a cursor
// in, a position out. Moving by screen lines needs layout and is layout.ts.
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import {
  adjacentBlock,
  adjacentLine,
  cellEnd,
  cellPos,
  cursorIndex,
  firstLine,
  firstNonBlank,
  isSpace,
  lastLine,
  lineAt,
  OBJECT,
} from "./lines.ts";
import type { Cell, Line } from "./lines.ts";

export type Target = {
  pos: number;
  // An operator takes the cell at the far end too (`e`, `$`, `f`).
  inclusive?: boolean;
  // An operator takes whole lines (`j`, `G`).
  linewise?: boolean;
};

export type MotionInput = {
  doc: ProseMirrorNode;
  // The cursor: the position of the cell it is on.
  pos: number;
  count: number | null;
  // Asked for by an operator: some motions stop elsewhere then (`dw` at a line's last word).
  op: boolean;
};

export type CharFind = { kind: "f" | "F" | "t" | "T"; ch: string };

const WORD = /[\p{L}\p{N}_]/u;

function classOf(ch: string, big: boolean): number {
  if (isSpace(ch)) return 0;
  if (big) return 1;
  if (ch === OBJECT) return 3;
  return WORD.test(ch) ? 1 : 2;
}

const lastIndex = (line: Line) => Math.max(0, line.cells.length - 1);

function wordForward(input: MotionInput, big: boolean): Target | null {
  let line = lineAt(input.doc, input.pos);
  if (!line) return null;
  let i = cursorIndex(line, input.pos);
  const count = input.count ?? 1;
  for (let n = 0; n < count; n++) {
    const at = (k: number) => classOf(line!.cells[k]!.ch, big);
    const length = line.cells.length;
    if (i < length) {
      const kind = at(i);
      if (kind !== 0) while (i < length && at(i) === kind) i++;
      while (i < length && at(i) === 0) i++;
    }
    if (i < length) continue;
    // An operator's last word ends with its line; it does not reach into the next one.
    if (input.op && n === count - 1) return { pos: line.to };
    let found = false;
    for (let next = adjacentLine(input.doc, line, 1); next;) {
      line = next;
      i = line.cells.findIndex((cell) => !isSpace(cell.ch));
      if (line.cells.length === 0) i = 0;
      if (i >= 0) {
        found = true;
        break;
      }
      next = adjacentLine(input.doc, line, 1);
    }
    if (!found) return { pos: input.op ? line.to : cellPos(line, lastIndex(line)) };
  }
  return { pos: cellPos(line, i) };
}

function wordBackward(input: MotionInput, big: boolean): Target | null {
  let line = lineAt(input.doc, input.pos);
  if (!line) return null;
  let i = cursorIndex(line, input.pos);
  const count = input.count ?? 1;
  for (let n = 0; n < count; n++) {
    const at = (k: number) => classOf(line!.cells[k]!.ch, big);
    if (i === 0 || line.cells.length === 0) {
      const previous = adjacentLine(input.doc, line, -1);
      if (!previous) break;
      line = previous;
      i = line.cells.length;
      if (i === 0) continue;
    }
    i--;
    while (i > 0 && at(i) === 0) i--;
    if (at(i) === 0) continue;
    const kind = at(i);
    while (i > 0 && at(i - 1) === kind) i--;
  }
  return { pos: cellPos(line, i) };
}

function wordEnd(input: MotionInput, big: boolean): Target | null {
  let line = lineAt(input.doc, input.pos);
  if (!line) return null;
  let i = cursorIndex(line, input.pos);
  const count = input.count ?? 1;
  for (let n = 0; n < count; n++) {
    const at = (k: number) => classOf(line!.cells[k]!.ch, big);
    i++;
    for (;;) {
      while (i < line.cells.length && at(i) === 0) i++;
      if (i < line.cells.length) break;
      const next = adjacentLine(input.doc, line, 1);
      if (!next) return { pos: cellPos(line, lastIndex(line)), inclusive: true };
      line = next;
      i = 0;
    }
    const kind = at(i);
    while (i + 1 < line.cells.length && at(i + 1) === kind) i++;
  }
  return { pos: cellPos(line, i), inclusive: true };
}

// `repeat`: asked again with `;` or `,`, where `t` must not stop at the character it is before.
export function findChar(input: MotionInput, find: CharFind, repeat = false): Target | null {
  const line = lineAt(input.doc, input.pos);
  if (!line) return null;
  const forward = find.kind === "f" || find.kind === "t";
  const till = find.kind === "t" || find.kind === "T";
  const step = forward ? 1 : -1;
  let left = input.count ?? 1;
  let i = cursorIndex(line, input.pos) + step * (till && repeat ? 2 : 1);
  for (; i >= 0 && i < line.cells.length; i += step) {
    if (line.cells[i]!.ch !== find.ch || --left > 0) continue;
    return forward
      ? { pos: cellPos(line, till ? i - 1 : i), inclusive: true }
      : { pos: cellPos(line, till ? i + 1 : i) };
  }
  return null;
}

const OPEN = "([{";
const CLOSE = ")]}";

// The block's cells in one row, so brackets pair up across a code block's lines.
function blockCells(line: Line): Cell[] {
  return line.block.lines.flatMap((each) => each.cells);
}

function matchBracket(input: MotionInput): Target | null {
  const line = lineAt(input.doc, input.pos);
  if (!line) return null;
  const cells = blockCells(line);
  // The bracket under the cursor, else the next one on its line.
  const i = cells.findIndex(
    (cell) => cell.pos >= input.pos && cell.pos < line.to && (OPEN + CLOSE).includes(cell.ch),
  );
  const from = cells[i];
  if (!from) return null;
  const opens = OPEN.includes(from.ch);
  const pair = opens ? CLOSE[OPEN.indexOf(from.ch)]! : OPEN[CLOSE.indexOf(from.ch)]!;
  const step = opens ? 1 : -1;
  let depth = 0;
  for (let k = i + step; k >= 0 && k < cells.length; k += step) {
    const ch = cells[k]!.ch;
    if (ch === from.ch) depth++;
    else if (ch === pair && depth-- === 0) return { pos: cells[k]!.pos, inclusive: true };
  }
  return null;
}

// `count` lines down or up, as far as there are lines; null when there is none that way.
export function lineSteps(
  doc: ProseMirrorNode,
  from: Line,
  dir: 1 | -1,
  count: number,
): Line | null {
  let line = from;
  for (let n = 0; n < count; n++) {
    const next = adjacentLine(doc, line, dir);
    if (!next) break;
    line = next;
  }
  return line === from ? null : line;
}

export function motion(key: string, input: MotionInput): Target | null {
  const { doc, pos, op } = input;
  const count = input.count ?? 1;
  const line = lineAt(doc, pos);
  if (!line) return null;
  const i = cursorIndex(line, pos);
  const length = line.cells.length;
  switch (key) {
    case "h":
    case "Backspace":
      return { pos: cellPos(line, Math.max(0, i - count)) };
    case "l":
    case " ":
      return { pos: cellPos(line, Math.min(i + count, op ? length : lastIndex(line))) };
    case "0":
      return { pos: line.from };
    case "^":
      return { pos: firstNonBlank(line) };
    case "$":
      return { pos: cellPos(line, lastIndex(line)), inclusive: true };
    case "w":
      return wordForward(input, false);
    case "W":
      return wordForward(input, true);
    case "b":
      return wordBackward(input, false);
    case "B":
      return wordBackward(input, true);
    case "e":
      return wordEnd(input, false);
    case "E":
      return wordEnd(input, true);
    case "%":
      return matchBracket(input);
    case "j":
    case "k": {
      const to = lineSteps(doc, line, key === "j" ? 1 : -1, count);
      return to && { pos: cellPos(to, Math.min(i, lastIndex(to))), linewise: true };
    }
    case "Enter":
    case "+":
    case "-": {
      const to = lineSteps(doc, line, key === "-" ? -1 : 1, count);
      return to && { pos: firstNonBlank(to), linewise: true };
    }
    case "gg": {
      const to = firstLine(doc);
      return to && { pos: firstNonBlank(to), linewise: true };
    }
    case "G": {
      const to = lastLine(doc);
      return to && { pos: firstNonBlank(to), linewise: true };
    }
    // A paragraph here is a block: `}` is the next one's start, `{` this one's or the one
    // before. For an operator they stop at the block's edges, so it never joins two.
    case "}": {
      if (op) return { pos: line.block.end };
      let block = line.block;
      for (let n = 0; n < count; n++) {
        const next = adjacentBlock(doc, block, 1);
        if (!next) {
          const last = block.lines[block.lines.length - 1]!;
          return { pos: cellPos(last, lastIndex(last)) };
        }
        block = next;
      }
      return { pos: block.start };
    }
    case "{": {
      if (op) return { pos: line.block.start };
      let block = line.block;
      let left = pos > block.start ? count - 1 : count;
      for (; left > 0; left--) {
        const previous = adjacentBlock(doc, block, -1);
        if (!previous) break;
        block = previous;
      }
      return { pos: block.start };
    }
    default:
      return null;
  }
}

export type Span = { from: number; to: number };

const BRACKETS: Record<string, [string, string]> = {
  "(": ["(", ")"],
  ")": ["(", ")"],
  b: ["(", ")"],
  "[": ["[", "]"],
  "]": ["[", "]"],
  "{": ["{", "}"],
  "}": ["{", "}"],
  B: ["{", "}"],
  "<": ["<", ">"],
  ">": ["<", ">"],
};

// `iw`, `a"`, `i(` and the like: what the object covers around the cursor.
export function textObject(
  doc: ProseMirrorNode,
  pos: number,
  around: boolean,
  key: string,
): Span | null {
  const line = lineAt(doc, pos);
  if (!line || line.cells.length === 0) return null;
  const { cells } = line;
  const i = cursorIndex(line, pos);
  if (key === "w" || key === "W") {
    const at = (k: number) => classOf(cells[k]!.ch, key === "W");
    const kind = at(i);
    let start = i;
    let end = i;
    while (start > 0 && at(start - 1) === kind) start--;
    while (end + 1 < cells.length && at(end + 1) === kind) end++;
    if (around) {
      const before = end;
      if (kind === 0) {
        // On the space between words: the space and the word after it.
        const next = end + 1 < cells.length ? at(end + 1) : 0;
        while (end + 1 < cells.length && at(end + 1) === next) end++;
      } else {
        while (end + 1 < cells.length && at(end + 1) === 0) end++;
        if (end === before) while (start > 0 && at(start - 1) === 0) start--;
      }
    }
    return { from: cellPos(line, start), to: cellEnd(line, end) };
  }
  if (key === '"' || key === "'" || key === "`") {
    const quotes = cells.flatMap((cell, k) => (cell.ch === key ? [k] : []));
    for (let q = 0; q + 1 < quotes.length; q += 2) {
      const open = quotes[q]!;
      const close = quotes[q + 1]!;
      if (i > close) continue;
      return around
        ? { from: cellPos(line, open), to: cellEnd(line, close) }
        : { from: cellEnd(line, open), to: cellPos(line, close) };
    }
    return null;
  }
  const pair = BRACKETS[key];
  if (!pair) return null;
  const [open, close] = pair;
  const all = blockCells(line);
  const at = all.findIndex((cell) => cell.pos === cells[i]!.pos);
  let depth = 0;
  let start = -1;
  for (let k = at; k >= 0; k--) {
    const ch = all[k]!.ch;
    if (ch === close && k !== at) depth++;
    else if (ch === open && depth-- === 0) {
      start = k;
      break;
    }
  }
  if (start < 0) return null;
  depth = 0;
  for (let k = start + 1; k < all.length; k++) {
    const ch = all[k]!.ch;
    if (ch === open) depth++;
    else if (ch === close && depth-- === 0) {
      return around
        ? { from: all[start]!.pos, to: all[k]!.pos + all[k]!.size }
        : { from: all[start]!.pos + all[start]!.size, to: all[k]!.pos };
    }
  }
  return null;
}
