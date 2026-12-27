// Dragging a card on a board: where the card would land, and what that writes (hold-drag.ts: when a touch
// is a drag).
// Places are in the board's own points: x from the first column, y from the columns' top.
import type { GroupKey, ViewRow } from "@lydie/contract";

export { dropMove, withMoved } from "@lydie/contract/screens";

export type BoardCard<R extends { id: string } = ViewRow> = { row: R; y: number; height: number };
export type BoardColumn<R extends { id: string } = ViewRow, K extends GroupKey = GroupKey> = {
  key: K;
  cards: readonly BoardCard<R>[];
};

export function cardAt<R extends { id: string }, K extends GroupKey>(
  columns: readonly BoardColumn<R, K>[],
  step: number,
  x: number,
  y: number,
) {
  const index = Math.floor(x / step);
  const column = columns[index];
  const card = column?.cards.find((each) => y >= each.y && y < each.y + each.height);
  return column && card ? { index, key: column.key, card } : null;
}

// `at`: its place among the column's other cards. `line`: where to draw that, null in an empty column.
export type DropPlace = { index: number; at: number; line: number | null };

export function dropPlace(
  columns: readonly BoardColumn<{ id: string }>[],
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
