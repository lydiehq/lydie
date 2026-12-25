// Where each item of a collection's list is. Heights are fixed for a text size, so the list knows
// the place of a row it has not drawn, and what is on screen follows from the scroll offset alone.
import { indexAt, prefixSums } from "@lydie/contract/collection";

import type { ListItem } from "./collection";

export type ListHeights = { row: number; group: number };

const TITLE_LINE = 22;
const VALUES_LINE = 24;
const GROUP_LINE = 20;

// `fontScale`: the system's text size. `values`: rows have a second line.
export function listHeights(fontScale: number, values: boolean): ListHeights {
  const lines = TITLE_LINE + (values ? VALUES_LINE : 0);
  return {
    row: Math.round(24 + lines * fontScale),
    group: Math.round(26 + GROUP_LINE * fontScale),
  };
}

// offsets[i]: where item i starts, below the head; the last one is where the list ends.
export function listOffsets(items: readonly ListItem[], heights: ListHeights): number[] {
  return prefixSums(items.map((item) => (item.kind === "row" ? heights.row : heights.group)));
}

// The items [start, end) between `top` and `top + height` of the list.
export function itemsOnScreen(
  offsets: readonly number[],
  top: number,
  height: number,
): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count === 0 || top + height <= 0) return { start: 0, end: 0 };
  const start = Math.min(count - 1, indexAt(offsets, Math.max(0, top)));
  const end = Math.min(count, indexAt(offsets, top + height) + 1);
  return { start, end: Math.max(start + 1, end) };
}
