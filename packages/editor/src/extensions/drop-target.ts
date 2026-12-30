import { Fragment } from "@tiptap/pm/model";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

import type { Point } from "./column-layout";
import type { BlockRange } from "./columns";

// Where blocks dragged by the handle land between other blocks, by Notion's rules. The pointer's
// row picks a block and its upper or lower half the gap above or below it, wherever the pointer
// is along the row. Where that gap is the edge of several containers at once (the end of a nested
// list is also the end of the item around it), how far right the blocks are held picks the level.
// ProseMirror's own choice follows the text position under the pointer instead, so in a one-line
// block the left half of the text meant "above" and the right half "below".

export type Line = { left: number; right: number; y: number };

export type DropTarget = {
  pos: number;
  // The blocks go in wrapped in a copy of their parent: a list item outside a list of its kind.
  wrap: boolean;
  // `pos` is between two items of a list that cannot hold the blocks: the list splits around them.
  split: boolean;
};

type Child = { node: ProseMirrorNode; pos: number; index: number; box: DOMRect };
type Level = { parent: ProseMirrorNode; child: Child; first: boolean; last: boolean };
type Side = "above" | "below";

// Children read on each side of the pointer's row in a long parent, found by bisection.
const WINDOW = 8;
// How far left of a level the blocks may be held and still land in it, so a drag straight down
// keeps its level through a few pixels of drift.
const SLACK = 8;

const grabs = new WeakMap<EditorView, number>();

// How far right of the dragged blocks' left edge the pointer took hold of them (negative from
// the handle, which is left of them), or null when the drag is over. With it the level follows
// where the blocks are held, not where the pointer is.
export function setDragGrab(view: EditorView, offset: number | null) {
  if (offset === null) grabs.delete(view);
  else grabs.set(view, offset);
}

export function boxAt(view: EditorView, pos: number) {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof Element)) return null;
  const box = dom.getBoundingClientRect();
  return box.height > 0 ? box : null;
}

// Their children lie side by side: the pointer's column picks one, not its row.
const sideBySide = (node: ProseMirrorNode) =>
  node.type.name === "columnList" || node.type.spec.tableRole === "row";

// Their first child is the item's own line: nothing goes above it inside the item.
const startsWithLine = (node: ProseMirrorNode) =>
  node.type.name === "listItem" || node.type.name === "taskItem";

const isList = (node: ProseMirrorNode) => /(^|\s)list(\s|$)/.test(node.type.spec.group ?? "");

// The children of `parent` (content starting at `start`) that are drawn, around the pointer's row.
function drawnChildren(view: EditorView, parent: ProseMirrorNode, start: number, y: number) {
  const count = parent.childCount;
  const offsets: number[] = [];
  for (let i = 0, pos = start; i < count; pos += parent.child(i).nodeSize, i++) offsets.push(pos);
  let from = 0;
  let to = count;
  if (count > WINDOW * 4 && !sideBySide(parent)) {
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      const box = boxAt(view, offsets[middle]!);
      if (!box || box.bottom <= y) low = middle + 1;
      else high = middle;
    }
    from = Math.max(0, low - WINDOW);
    to = Math.min(count, low + WINDOW);
  }
  const list: Child[] = [];
  for (let index = from; index < to; index++) {
    const pos = offsets[index]!;
    const box = boxAt(view, pos);
    if (box) list.push({ node: parent.child(index), pos, index, box });
  }
  return { list, fromStart: from === 0, toEnd: to === count };
}

function pick(list: readonly Child[], parent: ProseMirrorNode, point: Point) {
  if (sideBySide(parent)) {
    let best = list[0]!;
    let distance = Number.POSITIVE_INFINITY;
    for (const child of list) {
      const d = Math.max(child.box.left - point.x, point.x - child.box.right, 0);
      if (d < distance) [best, distance] = [child, d];
    }
    return { child: best, side: null };
  }
  for (const [i, child] of list.entries()) {
    if (point.y >= child.box.bottom) continue;
    if (point.y >= child.box.top) return { child, side: null };
    const previous = list[i - 1];
    return previous && point.y - previous.box.bottom < child.box.top - point.y
      ? { child: previous, side: "below" as const }
      : { child, side: "above" as const };
  }
  return { child: list.at(-1)!, side: "below" as const };
}

// The horizontal line a drop at `pos` (between blocks) shows: as wide as the block before it, or
// after it, halfway to the other one.
export function gapLine(view: EditorView, pos: number): Line | null {
  const $pos = view.state.doc.resolve(pos);
  const before = $pos.nodeBefore;
  if (!before && !$pos.nodeAfter) return null;
  const dom = view.nodeDOM(pos - (before ? before.nodeSize : 0));
  if (!(dom instanceof HTMLElement)) return null;
  const box = dom.getBoundingClientRect();
  const style = getComputedStyle(dom);
  let y = before ? box.bottom : box.top;
  const next = before && $pos.nodeAfter ? view.nodeDOM(pos) : null;
  if (next instanceof HTMLElement) {
    const nextBox = next.getBoundingClientRect();
    if (nextBox.height > 0) y = (y + nextBox.top) / 2;
  }
  // The page's gutter is padding on both sides of a top-level block; what a block adds on its
  // left (a list's indent, a quote's bar) is its own, and a block beside it starts before that.
  const gutter = Number.parseFloat(style.paddingRight) || 0;
  let left = box.left + gutter;
  // A list item's box starts at its text: the line starts at its marker, in the list's padding.
  const list = dom.tagName === "LI" ? dom.parentElement : null;
  if (list && list.dataset.type !== "taskList") {
    left =
      list.getBoundingClientRect().left +
      (Number.parseFloat(getComputedStyle(list).paddingRight) || 0);
  }
  return { left, right: box.right - gutter, y };
}

function gapAt(
  level: Level,
  outer: Level | undefined,
  side: Side,
  content: Fragment,
  wrapped: Fragment | null,
): DropTarget | null {
  const { parent, child } = level;
  const below = side === "below";
  const index = child.index + (below ? 1 : 0);
  const pos = below ? child.pos + child.node.nodeSize : child.pos;
  if (index === 0 && startsWithLine(parent)) return null;
  if (parent.canReplace(index, index, content)) return { pos, wrap: false, split: false };
  if (wrapped) {
    // Beside a list of their kind, the items join it.
    const kind = wrapped.firstChild!.type;
    const after = index < parent.childCount ? parent.child(index) : null;
    if (after?.type === kind) return { pos: pos + 1, wrap: false, split: false };
    const before = index > 0 ? parent.child(index - 1) : null;
    if (before?.type === kind) return { pos: pos - 1, wrap: false, split: false };
    if (parent.canReplace(index, index, wrapped)) return { pos, wrap: true, split: false };
  }
  if (!outer || !isList(parent) || index === 0 || index === parent.childCount) return null;
  const outside = outer.child.index + 1;
  if (outer.parent.canReplace(outside, outside, content)) return { pos, wrap: false, split: true };
  if (wrapped && outer.parent.canReplace(outside, outside, wrapped)) {
    return { pos, wrap: true, split: true };
  }
  return null;
}

// Where the blocks of `source` would land for a pointer at `point`, or null when it is over the
// dragged blocks themselves or nothing can take them there.
export function dropTargetAt(
  view: EditorView,
  source: BlockRange,
  point: Point,
): DropTarget | null {
  const { doc } = view.state;
  const levels: Level[] = [];
  let side: Side;
  let parent = doc;
  let drawn = drawnChildren(view, doc, 0, point.y);
  if (!drawn.list.length) return null;
  for (;;) {
    const found = pick(drawn.list, parent, point);
    const { child } = found;
    if (child.pos >= source.from && child.pos + child.node.nodeSize <= source.to) return null;
    const across = sideBySide(parent);
    levels.push({
      parent,
      child,
      first: across || (drawn.fromStart && drawn.list[0] === child),
      last: across || (drawn.toEnd && drawn.list.at(-1) === child),
    });
    if (!found.side && !child.node.isTextblock && !child.node.isLeaf && !child.node.isAtom) {
      const inner = drawnChildren(view, child.node, child.pos + 1, point.y);
      if (inner.list.length) {
        parent = child.node;
        drawn = inner;
        continue;
      }
    }
    side = found.side ?? (point.y < (child.box.top + child.box.bottom) / 2 ? "above" : "below");
    break;
  }

  const content = doc.slice(source.from, source.to).content;
  const from = doc.resolve(source.from).parent;
  const wrapped = from === doc ? null : Fragment.from(from.type.create(from.attrs, content));
  // Innermost first.
  const gaps: (DropTarget & { left: number })[] = [];
  for (let depth = levels.length - 1; depth >= 0; depth--) {
    const level = levels[depth]!;
    const gap = gapAt(level, levels[depth - 1], side, content, wrapped);
    if (gap) gaps.push({ ...gap, left: gapLine(view, gap.pos)?.left ?? 0 });
    if (!(side === "above" ? level.first : level.last)) break;
  }

  const held = point.x - (grabs.get(view) ?? 0) + SLACK;
  let best: (typeof gaps)[number] | null = null;
  for (const gap of gaps) {
    if (gap.left <= held && (!best || gap.left > best.left)) best = gap;
  }
  if (!best) {
    // Held left of every level: the outermost one, which reaches furthest left.
    for (const gap of gaps) if (!best || gap.left < best.left) best = gap;
  }
  return best && { pos: best.pos, wrap: best.wrap, split: best.split };
}
