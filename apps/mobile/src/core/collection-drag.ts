// Dragging a card on a board: when a touch is one, where the card would land, and what that writes.
// Places are in the board's own points: x from the first column, y from the columns' top.
import type { GroupKey, ViewRow } from "@lydie/contract";

import type { CardMove } from "./collection";

// Held this long, a finger that moves takes the card. Held still for longer, the system opens the
// card's menu; moved sooner, it scrolls.
const HOLD_MS = 250;
const STILL = 8;
// Less than the system needs to begin a scroll, which then could not be stopped.
const TAKES = 3;

export function touchIs(heldMs: number, dx: number, dy: number): "waiting" | "scroll" | "drag" {
  const moved = Math.hypot(dx, dy);
  if (heldMs < HOLD_MS) return moved > STILL ? "scroll" : "waiting";
  return moved >= TAKES ? "drag" : "waiting";
}

export type BoardCard = { row: ViewRow; y: number; height: number };
export type BoardColumn = { key: GroupKey; cards: readonly BoardCard[] };

export function cardAt(columns: readonly BoardColumn[], step: number, x: number, y: number) {
  const index = Math.floor(x / step);
  const column = columns[index];
  const card = column?.cards.find((each) => y >= each.y && y < each.y + each.height);
  return column && card ? { index, key: column.key, card } : null;
}

// `at`: its place among the column's other cards. `line`: where to draw that, null in an empty column.
export type DropPlace = { index: number; at: number; line: number | null };

export function dropPlace(
  columns: readonly BoardColumn[],
  step: number,
  gap: number,
  { x, y, id }: { x: number; y: number; id: string },
): DropPlace | null {
  if (columns.length === 0) return null;
  const index = Math.max(0, Math.min(columns.length - 1, Math.floor(x / step)));
  const others = columns[index]!.cards.filter(({ row }) => row.id !== id);
  const next = others.findIndex((card) => card.y + card.height / 2 > y);
  const at = next === -1 ? others.length : next;
  const before = others[at];
  const after = others[at - 1];
  const line = before ? before.y - gap / 2 : after ? after.y + after.height + gap / 2 : null;
  return { index, at, line };
}

// What a drop writes; null when it changes nothing. `manual`: the view has no sorts, so its pages
// stand where they are put.
export function dropMove(
  columns: readonly BoardColumn[],
  { row, from }: { row: ViewRow; from: GroupKey },
  { index, at }: Pick<DropPlace, "index" | "at">,
  manual: boolean,
): CardMove | null {
  const column = columns[index];
  if (!column) return null;
  const { key, cards } = column;
  const same = key === from;
  const was = cards.findIndex((card) => card.row.id === row.id);
  if (same && (!manual || was === at)) return null;
  const others = cards.filter((card) => card.row.id !== row.id);
  const beforeId = others[at]?.row.id;
  const afterId = others[at - 1]?.row.id;
  return {
    row,
    ...(same ? {} : { group: key, from }),
    ...(manual && beforeId ? { beforeId } : manual && afterId ? { afterId } : {}),
  };
}

// A card painted where it was dropped until the views have the change.
export type Moved = { row: ViewRow; from: GroupKey; to: GroupKey; beforeId: string | null };

export function withMoved(
  rows: readonly ViewRow[],
  key: GroupKey,
  moved: Iterable<Moved>,
): readonly ViewRow[] {
  let shown = rows;
  for (const { row, from, to, beforeId } of moved) {
    if (key !== from && key !== to) continue;
    const others = shown.filter((each) => each.id !== row.id);
    if (key === to) {
      const at = beforeId ? others.findIndex((each) => each.id === beforeId) : -1;
      others.splice(at === -1 ? others.length : at, 0, row);
    }
    shown = others;
  }
  return shown;
}

// How hard a finger near an edge pulls the board along: -1 at the start, 1 at the end, 0 between.
export function edgePull(at: number, size: number, edge: number): number {
  if (at < edge) return Math.max(-1, (at - edge) / edge);
  if (at > size - edge) return Math.min(1, (at - size + edge) / edge);
  return 0;
}
