// What Vim needs from the page as it is laid out: screen lines for `j` and `k` (a paragraph
// wraps over many), and scrolling.
import type { EditorView } from "@lydie/plugin-api/editor";

import { adjacentLine, cursorIndex, lineAt } from "./lines.ts";
import type { Line } from "./lines.ts";
import type { Layout } from "./vim.ts";

type Rect = { left: number; top: number; bottom: number };

// How far `j` looks for the next screen line before giving up (a long way past a tall embed).
const SCAN_LIMIT = 4000;

const middle = (rect: Rect) => (rect.top + rect.bottom) / 2;

// `rect` is on a screen line under (dir 1) or over (dir -1) `from`'s.
function beyond(rect: Rect, from: Rect, dir: 1 | -1): boolean {
  return dir > 0
    ? rect.top >= from.bottom - 2 || middle(rect) >= from.bottom
    : rect.bottom <= from.top + 2 || middle(rect) <= from.top;
}

// The cursor positions after (or before) one, nearest first, across lines.
function* positions(view: EditorView, pos: number, dir: 1 | -1): Generator<number> {
  const { doc } = view.state;
  let line: Line | null = lineAt(doc, pos);
  if (!line) return;
  let i = cursorIndex(line, pos) + dir;
  for (let seen = 0; line && seen < SCAN_LIMIT;) {
    for (; i >= 0 && i < line.cells.length; i += dir, seen++) yield line.cells[i]!.pos;
    line = adjacentLine(doc, line, dir);
    if (!line) return;
    if (line.cells.length === 0) {
      seen++;
      yield line.from;
    }
    i = dir > 0 ? 0 : line.cells.length - 1;
  }
}

function scroller(view: EditorView): HTMLElement | null {
  for (let el = view.dom.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && el.scrollHeight > el.clientHeight) {
      return el;
    }
  }
  return null;
}

export function createLayout(view: EditorView): Layout {
  const rectAt = (pos: number): Rect | null => {
    try {
      const rect = view.coordsAtPos(pos, 1);
      // Hidden text (a closed toggle's) has no box.
      return rect.bottom > rect.top ? rect : null;
    } catch {
      return null;
    }
  };
  return {
    vertical(pos, dir, x) {
      const from = rectAt(pos);
      if (!from) return null;
      const goal = x ?? from.left;
      let row: Rect | null = null;
      let best: number | null = null;
      let distance = Infinity;
      for (const candidate of positions(view, pos, dir)) {
        const rect = rectAt(candidate);
        if (!rect) continue;
        if (!row) {
          if (!beyond(rect, from, dir)) continue;
          row = rect;
        } else if (beyond(rect, row, dir)) {
          break;
        } else if (beyond(rect, row, dir > 0 ? -1 : 1)) {
          // Back above the row found (the top of a second column): not this row.
          continue;
        }
        const off = Math.abs(rect.left - goal);
        if (off < distance) {
          distance = off;
          best = candidate;
        }
      }
      return best === null ? null : { pos: best, x: goal };
    },

    page(pos, dir, x) {
      const from = rectAt(pos);
      const box = scroller(view);
      if (!from || !box) return null;
      const frame = box.getBoundingClientRect();
      const half = box.clientHeight / 2;
      const before = box.scrollTop;
      box.scrollTop = before + dir * half;
      // The cursor keeps its place on the screen; where the page could not scroll that far
      // (its top or bottom), it moves the rest of the way.
      const rest = dir * half - (box.scrollTop - before);
      const top = Math.max(frame.top + 8, Math.min(middle(from) + rest, frame.bottom - 8));
      const found = view.posAtCoords({ left: x ?? from.left, top });
      if (!found) return null;
      return found.pos;
    },

    reveal(pos, where) {
      const from = rectAt(pos);
      const box = scroller(view);
      if (!from || !box) return;
      const frame = box.getBoundingClientRect();
      const margin = 24;
      const target =
        where === "center"
          ? frame.top + box.clientHeight / 2 - (from.bottom - from.top) / 2
          : where === "top"
            ? frame.top + margin
            : frame.bottom - margin - (from.bottom - from.top);
      box.scrollTop += from.top - target;
    },
  };
}
