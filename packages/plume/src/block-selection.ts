import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { NodeSelection, Selection } from "prosemirror-state";
import type { Command, EditorState, SelectionBookmark } from "prosemirror-state";
import type { Mappable } from "prosemirror-transform";

import { namesOf } from "./names";

// Whole sibling blocks, from the anchor block to the head block (positions before each), as
// Notion selects them: Escape on a block, then Shift-Arrow. It draws no caret and no text
// highlight; views tint the blocks (`SelectionRange.blocks`).
export class BlockSelection extends Selection {
  // The positions before the anchor block and before the head block.
  readonly anchorBlock: number;
  readonly headBlock: number;

  constructor(doc: PMNode, anchorBlock: number, headBlock: number) {
    const $from = doc.resolve(Math.min(anchorBlock, headBlock));
    const last = Math.max(anchorBlock, headBlock);
    const $to = doc.resolve(last + doc.nodeAt(last)!.nodeSize);
    const backward = headBlock < anchorBlock;
    super(backward ? $to : $from, backward ? $from : $to);
    this.anchorBlock = anchorBlock;
    this.headBlock = headBlock;
  }

  // The sibling blocks from `from` to `to`, the anchor at the end when `backward`.
  static create(doc: PMNode, from: number, to: number, backward = false): BlockSelection {
    const last = to - doc.resolve(to).nodeBefore!.nodeSize;
    return backward ? new BlockSelection(doc, last, from) : new BlockSelection(doc, from, last);
  }

  get backward(): boolean {
    return this.headBlock < this.anchorBlock;
  }

  override map(doc: PMNode, mapping: Mappable): Selection {
    return resolved(doc, mapping.map(this.from, 1), mapping.map(this.to, -1), this.backward);
  }

  override eq(other: Selection): boolean {
    return (
      other instanceof BlockSelection &&
      other.anchorBlock === this.anchorBlock &&
      other.headBlock === this.headBlock
    );
  }

  override toJSON() {
    return { type: "plumeBlocks", anchor: this.anchorBlock, head: this.headBlock };
  }

  static override fromJSON(doc: PMNode, json: { anchor: number; head: number }): BlockSelection {
    return new BlockSelection(doc, json.anchor, json.head);
  }

  override getBookmark() {
    return bookmark(this.from, this.to, this.backward);
  }

  // The sibling blocks that cover `a` to `b` (the web's `blocksBetween`): the block itself when
  // both are in one, the container when they are in different ones. A list item's first line
  // stands for the item, as its handle does.
  static around(doc: PMNode, a: number, b: number): BlockSelection | null {
    let range = blocksBetween(doc, a, b);
    for (;;) {
      if (!range || doc.nodeAt(range.from)!.nodeSize !== range.to - range.from) break;
      const $block = doc.resolve(range.from);
      if (
        $block.depth === 0 ||
        $block.index() !== 0 ||
        !namesOf(doc.type.schema).isItem($block.parent)
      )
        break;
      range = { from: $block.before(), to: $block.after() };
    }
    return range && BlockSelection.create(doc, range.from, range.to, a > b);
  }
}

// The blocks between two mapped positions, or a caret near where they were.
function resolved(doc: PMNode, from: number, to: number, backward: boolean): Selection {
  if (from < to && to <= doc.content.size) {
    const $from = doc.resolve(from);
    if ($from.nodeAfter?.isBlock && $from.sameParent(doc.resolve(to))) {
      return BlockSelection.create(doc, from, to, backward);
    }
  }
  return Selection.near(doc.resolve(Math.min(from, doc.content.size)));
}

const bookmark = (from: number, to: number, backward: boolean): SelectionBookmark => ({
  map: (mapping) => bookmark(mapping.map(from, 1), mapping.map(to, -1), backward),
  resolve: (doc) => resolved(doc, from, to, backward),
});

type Range = { from: number; to: number };

// Rows, cells and columns are not blocks of their own: a range among them stands for the block
// they are in. So does a nested list alone, which is its item's.
function liftable($pos: ResolvedPos, depth: number) {
  if (depth === 0) return false;
  const parent = $pos.node(depth);
  const names = namesOf(parent.type.schema);
  if (parent.type.spec.tableRole || names.isTablePart(parent) || names.is(parent, "columnList"))
    return true;
  const self = depth < $pos.depth ? $pos.node(depth + 1) : null;
  return Boolean(self && names.isList(self) && !names.isList(parent));
}

// The sibling blocks that cover the document from `a` to `b`.
export function blocksBetween(doc: PMNode, a: number, b: number): Range | null {
  const $from = doc.resolve(Math.min(a, b));
  const $to = doc.resolve(Math.max(a, b));
  const range = $from.blockRange($to);
  if (!range) return null;
  let { depth } = range;
  while (liftable($from, depth)) depth -= 1;
  if (depth === range.depth) return { from: range.start, to: range.end };
  return { from: $from.before(depth + 1), to: $to.after(depth + 1) };
}

// One level out: the block that holds the range.
function lifted(doc: PMNode, range: Range): Range | null {
  const $from = doc.resolve(range.from);
  if ($from.depth === 0) return null;
  return blocksBetween(doc, $from.before(), $from.after());
}

const blockAt = (doc: PMNode, pos: number): Range => ({
  from: pos,
  to: pos + doc.nodeAt(pos)!.nodeSize,
});

BlockSelection.prototype.visible = false;
try {
  Selection.jsonID("plumeBlocks", BlockSelection);
} catch {
  // Registered already: a hot reload evaluated this module again.
}

const isBlocks = (state: EditorState): BlockSelection | null =>
  state.selection instanceof BlockSelection ? state.selection : null;

// The positions before the anchor block and the head block. A block selected as a node (the web's
// Escape) counts, an image or another object does not.
function endsOf(selection: Selection): { anchor: number; head: number } | null {
  if (selection instanceof BlockSelection)
    return { anchor: selection.anchorBlock, head: selection.headBlock };
  if (!(selection instanceof NodeSelection)) return null;
  const { node, from } = selection;
  return node.isBlock && !node.isAtom ? { anchor: from, head: from } : null;
}

// Shift-click with blocks selected: the selection reaches from its anchor block to the block at
// `pos`.
export function extendBlocks(pos: number): Command {
  return (state, dispatch) => {
    const { doc, selection } = state;
    const ends = endsOf(selection);
    if (!ends) return false;
    const anchor = blockAt(doc, ends.anchor);
    const backward = pos < anchor.from;
    const range = blocksBetween(doc, backward ? pos : anchor.from, backward ? anchor.to : pos);
    if (!range) return false;
    dispatch?.(state.tr.setSelection(BlockSelection.create(doc, range.from, range.to, backward)));
    return true;
  };
}

// Escape: the top-level block the selection is in, as the web selects it. With blocks already
// selected the key is the host's.
export const selectBlock: Command = (state, dispatch) => {
  if (isBlocks(state)) return false;
  const { $from, $to } = state.selection;
  if ($from.depth === 0 && $to.depth === 0) {
    const blocks = BlockSelection.around(state.doc, state.selection.from, state.selection.to - 1);
    if (!blocks) return false;
    dispatch?.(state.tr.setSelection(blocks));
    return true;
  }
  const anchor = $from.before(1);
  const head = $to.depth === 0 ? $to.pos - ($to.nodeBefore?.nodeSize ?? 0) : $to.before(1);
  dispatch?.(state.tr.setSelection(new BlockSelection(state.doc, anchor, head)));
  return true;
};

// In a closed container that is no toggle: out of a toggle's hidden blocks the caret goes to its line.
function hiddenForGood($pos: ResolvedPos): boolean {
  const names = namesOf($pos.doc.type.schema);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (names.isClosed(node) && !names.isToggle(node)) return true;
  }
  return false;
}

// The keys on selected blocks.
export function blockKeys() {
  // Shift-ArrowUp/Down: the head moves one block on, growing the selection or, on the anchor's
  // other side, shrinking it. Past the first or last block of a list or another container, the
  // container itself becomes the selected block and the head moves on from there.
  const extend =
    (direction: "up" | "down"): Command =>
    (state, dispatch) => {
      const { doc, selection } = state;
      const ends = endsOf(selection);
      if (!ends) return false;
      const down = direction === "down";
      let anchor = blockAt(doc, ends.anchor);
      let head = blockAt(doc, ends.head);
      for (;;) {
        const $edge = doc.resolve(down ? head.to : head.from);
        const next = down ? $edge.nodeAfter : $edge.nodeBefore;
        if (next) {
          const shrinking = down ? head.from < anchor.from : head.to > anchor.to;
          const range = shrinking
            ? down
              ? { from: head.to, to: anchor.to }
              : { from: anchor.from, to: head.from }
            : down
              ? { from: anchor.from, to: head.to + next.nodeSize }
              : { from: head.from - next.nodeSize, to: anchor.to };
          const made = BlockSelection.create(doc, range.from, range.to, shrinking === down);
          dispatch?.(state.tr.setSelection(made).scrollIntoView());
          return true;
        }
        const outer = lifted(doc, head);
        if (!outer) return true;
        anchor = head = outer;
      }
    };

  // ArrowUp/Down: the block beside the head alone, out of containers at their edges.
  const move =
    (direction: "up" | "down"): Command =>
    (state, dispatch) => {
      const ends = isBlocks(state);
      if (!ends) return false;
      const { doc } = state;
      const down = direction === "down";
      let head = blockAt(doc, ends.headBlock);
      for (;;) {
        const $edge = doc.resolve(down ? head.to : head.from);
        const next = down ? $edge.nodeAfter : $edge.nodeBefore;
        const outer = next ? null : lifted(doc, head);
        if (outer) {
          head = outer;
          continue;
        }
        const from = !next ? head.from : down ? head.to : head.from - next.nodeSize;
        const to = from + (next ?? doc.nodeAt(from)!).nodeSize;
        dispatch?.(state.tr.setSelection(BlockSelection.create(doc, from, to)).scrollIntoView());
        return true;
      }
    };

  // Return: the caret at the end of the anchor block's text. Never a new line in place of the
  // blocks, and never into what a closed container hides.
  const enter: Command = (state, dispatch) => {
    const ends = endsOf(state.selection);
    if (!ends) return false;
    const { from, to } = blockAt(state.doc, ends.anchor);
    const caret = Selection.findFrom(state.doc.resolve(to), -1, true);
    if (caret && caret.from > from && !hiddenForGood(caret.$from))
      dispatch?.(state.tr.setSelection(caret).scrollIntoView());
    return true;
  };

  // Backspace and Delete: the blocks go, and a list all of whose items went.
  const remove: Command = (state, dispatch) => {
    if (!isBlocks(state)) return false;
    const { from, to } = state.selection;
    dispatch?.(state.tr.deleteRange(from, to).scrollIntoView());
    return true;
  };

  return { extend, move, enter, remove };
}

// Whether whole blocks are selected, however a view has them. Typing then does nothing: a stray key
// must not wipe them.
export const selectsBlocks = (selection: Selection): boolean => endsOf(selection) !== null;

// What a preset's block commands (`SelectedBlocks`) read of this selection.
export const blockSelection = {
  range: (state: EditorState) => {
    const blocks = isBlocks(state);
    return blocks ? { from: blocks.from, to: blocks.to } : null;
  },
  select: (doc: PMNode, from: number, to: number): Selection =>
    BlockSelection.create(doc, from, to),
};
