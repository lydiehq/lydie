// Dragging a page in the tree: where it would land, what a step up or down is, and who would see it then.
// Places are the list's own: y from the top of what scrolls.
import { inSections, isOpen, rowIn } from "@lydie/contract/screens";
import type { ArrangeItem, ArrangeRow, Listed, Placement } from "@lydie/contract/screens";

export { audienceChange, rowIn, stepMove } from "@lydie/contract/screens";
export type { Placement } from "@lydie/contract/screens";

export type Spot = { y: number; height: number };

export type TreeDrop = Placement & {
  // The section it lands in, by its key.
  section: string;
  // The row it goes into, or the item and edge the line is drawn at, as deep as it will stand.
  mark:
    | { kind: "into"; id: string }
    | { kind: "line"; key: string; edge: "top" | "bottom"; depth: number };
};

// The row and what shows of its subtree.
export function subtreeIn(items: readonly ArrangeItem[], id: string): Set<string> {
  const rows = pageRows(items);
  const at = rows.findIndex((row) => row.id === id);
  if (at < 0) return new Set();
  const end = rows.findIndex((row, i) => i > at && row.depth <= rows[at]!.depth);
  return new Set(rows.slice(at, end < 0 ? undefined : end).map((row) => row.id));
}
const pageRows = (items: readonly ArrangeItem[]) =>
  items.flatMap((item) => (item.kind === "page" && item.key === item.row.id ? [item.row] : []));

// `y`: where the finger is. `deeper`: how many levels it has moved to the right since it took the row.
export function treeDrop(
  items: readonly ArrangeItem[],
  spots: ReadonlyMap<string, Spot>,
  id: string,
  y: number,
  deeper: number,
): TreeDrop | null {
  const listed = inSections(items);
  const from = rowIn(items, id);
  if (!from) return null;
  const moving = subtreeIn(items, id);
  let at = -1;
  for (const [i, { item }] of listed.entries()) {
    const spot = spots.get(item.key);
    if (spot && spot.y <= y && (at < 0 || spot.y >= spots.get(listed[at]!.item.key)!.y)) at = i;
  }
  const over = listed[at];
  if (!over || over.section === null) return null;
  const { item, section } = over;
  const drop = placeAt();
  if (!drop) return null;
  if (drop.parentId === null && !isOpen(section)) return null;
  return isWhereItIs(listed, from, drop) ? null : drop;

  function placeAt(): TreeDrop | null {
    const top = (): TreeDrop | null => {
      const first = listed
        .slice(at + 1)
        .find((each) => each.section !== section || each.item.kind === "page");
      if (first?.section === section && first.item.kind === "page")
        return moving.has(first.item.key) ? null : before(first.item.row);
      return {
        parentId: null,
        section,
        mark: { kind: "line", key: item.key, edge: "bottom", depth: 0 },
      };
    };
    if (item.kind === "section" || item.kind === "empty") return top();
    if (item.kind === "more") {
      const last = rowsOf(section).findLast(
        (row) => row.depth === item.depth && spotY(row.id) <= y,
      );
      return last && !moving.has(last.id) ? after(last, item.key) : null;
    }
    if (item.kind !== "page" || moving.has(item.key)) return null;
    const { row } = item;
    const spot = spots.get(item.key)!;
    const part = (y - spot.y) / spot.height;
    const edge = row.sheet ? 0.5 : 0.25;
    if (part < edge) return before(row);
    if (part < 1 - edge) return { parentId: row.id, section, mark: { kind: "into", id: row.id } };
    return below(row);
  }

  function rowsOf(key: string): ArrangeRow[] {
    return listed.flatMap((each) =>
      each.section === key && each.item.kind === "page" ? [each.item.row] : [],
    );
  }
  function spotY(key: string): number {
    return spots.get(key)?.y ?? Number.POSITIVE_INFINITY;
  }
  function before(row: ArrangeRow): TreeDrop {
    const mark = { kind: "line", key: row.id, edge: "top", depth: row.depth } as const;
    return { parentId: row.page.parentId, beforeId: row.id, section, mark };
  }
  function after(row: ArrangeRow, key = row.id): TreeDrop {
    const mark = { kind: "line", key, edge: "bottom", depth: row.depth } as const;
    return { parentId: row.page.parentId, afterId: row.id, section, mark };
  }
  // Under a row: its first child when they show; else beside it, or beside one it is the last of, as far
  // to the left as the finger is.
  function below(row: ArrangeRow): TreeDrop {
    const rows = rowsOf(section).filter((each) => !moving.has(each.id));
    const i = rows.findIndex((each) => each.id === row.id);
    const next = rows[i + 1];
    if (next && next.depth > row.depth) {
      const mark = { kind: "line", key: row.id, edge: "bottom", depth: next.depth } as const;
      return { parentId: row.id, beforeId: next.id, section, mark };
    }
    const wanted = Math.max(next?.depth ?? 0, from!.row.depth + deeper);
    let anchor = row;
    for (let j = i; j >= 0 && anchor.depth > wanted; j--)
      if (rows[j]!.depth < anchor.depth) anchor = rows[j]!;
    const mark = { kind: "line", key: row.id, edge: "bottom", depth: anchor.depth } as const;
    return { parentId: anchor.page.parentId, afterId: anchor.id, section, mark };
  }
}

function isWhereItIs(
  listed: readonly Listed[],
  { row, section }: { row: ArrangeRow; section: string },
  drop: TreeDrop,
): boolean {
  if (drop.section !== section || drop.parentId !== row.page.parentId) return false;
  const siblings = listed.flatMap((each) =>
    each.section === section &&
    each.item.kind === "page" &&
    each.item.row.page.parentId === row.page.parentId
      ? [each.item.row.id]
      : [],
  );
  const at = siblings.indexOf(row.id);
  if (drop.beforeId) return siblings[at + 1] === drop.beforeId;
  if (drop.afterId) return siblings[at - 1] === drop.afterId;
  return at === siblings.length - 1;
}
