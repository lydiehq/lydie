// Letting a card go on a board: what that writes, and how it looks until the views have it.
import type { GroupKey, ViewRow } from "../../database/index.ts";
import type { CardMove } from "./writes.ts";

export type DropColumn = { key: GroupKey; cards: readonly { row: ViewRow }[] };

// What a drop writes; null when it changes nothing. `manual`: the view has no sorts, so its pages
// stand where they are put.
export function dropMove(
  columns: readonly DropColumn[],
  { row, from }: { row: ViewRow; from: GroupKey },
  { index, at }: { index: number; at: number },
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
