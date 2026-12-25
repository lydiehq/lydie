import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState } from "prosemirror-state";
import type { Mappable } from "prosemirror-transform";

// Whole sibling blocks, from the anchor block to the head block (positions before each), as
// Notion selects them: Escape on a block, then Shift-Arrow. It draws no caret and no text
// highlight; views tint the blocks (`SelectionRange.blocks`).
export class BlockSelection extends Selection {
  // The positions before the anchor block and before the head block.
  readonly anchorBlock: number;
  readonly headBlock: number;

  constructor(doc: PMNode, anchorBlock: number, headBlock: number) {
    const from = Math.min(anchorBlock, headBlock);
    const last = Math.max(anchorBlock, headBlock);
    const to = last + doc.nodeAt(last)!.nodeSize;
    super(doc.resolve(from), doc.resolve(to));
    this.anchorBlock = anchorBlock;
    this.headBlock = headBlock;
  }

  override map(doc: PMNode, mapping: Mappable): Selection {
    const anchor = mapping.mapResult(this.anchorBlock, 1);
    const head = mapping.mapResult(this.headBlock, 1);
    const $anchor = doc.resolve(anchor.pos);
    const $head = doc.resolve(head.pos);
    if (
      !anchor.deleted &&
      !head.deleted &&
      $anchor.nodeAfter?.isBlock &&
      $head.nodeAfter?.isBlock &&
      $anchor.sameParent($head)
    ) {
      return new BlockSelection(doc, anchor.pos, head.pos);
    }
    return Selection.near(doc.resolve(mapping.map(this.head)), 1);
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

  // The sibling blocks that cover `a` to `b` (the web's `blocksBetween`): the block itself when
  // both are in one, the container when they are in different ones. A list item's first line
  // stands for the item, as its handle does.
  static around(doc: PMNode, a: number, b: number): BlockSelection | null {
    let range = blocksBetween(doc, a, b);
    for (;;) {
      if (!range || doc.nodeAt(range.from)!.nodeSize !== range.to - range.from) break;
      const $block = doc.resolve(range.from);
      if ($block.depth === 0 || $block.index() !== 0 || !ITEMS.has($block.parent.type.name)) break;
      range = { from: $block.before(), to: $block.after() };
    }
    return range && selectRange(doc, range, a > b);
  }
}

type Range = { from: number; to: number };

const ITEMS = new Set(["listItem", "taskItem"]);
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const GRID = new Set(["table", "tableRow", "tableCell", "tableHeader", "columnList"]);

// Rows, cells and columns are not blocks of their own: a range among them stands for the block
// they are in. So does a nested list alone, which is its item's.
function liftable($pos: ResolvedPos, depth: number) {
  if (depth === 0) return false;
  const parent = $pos.node(depth);
  if (parent.type.spec.tableRole || GRID.has(parent.type.name)) return true;
  const self = depth < $pos.depth ? $pos.node(depth + 1) : null;
  return Boolean(self && LISTS.has(self.type.name) && !LISTS.has(parent.type.name));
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

// The blocks of `range`, the anchor at the end when `backward`.
function selectRange(doc: PMNode, range: Range, backward: boolean): BlockSelection {
  const last = range.to - doc.resolve(range.to).nodeBefore!.nodeSize;
  return backward
    ? new BlockSelection(doc, last, range.from)
    : new BlockSelection(doc, range.from, last);
}

BlockSelection.prototype.visible = false;
Selection.jsonID("plumeBlocks", BlockSelection);

const isBlocks = (state: EditorState): BlockSelection | null =>
  state.selection instanceof BlockSelection ? state.selection : null;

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

// A selection of sibling blocks the arrows grow and move: Plume's own, or a host's
// (`SelectedBlocks.siblings`).
export type SiblingBlocks = {
  // The positions before the anchor block and before the head block; null for other selections.
  ends(state: EditorState): { anchor: number; head: number } | null;
  // The blocks from `from` to `to`, the anchor at the end when `backward`.
  select(doc: PMNode, from: number, to: number, backward: boolean): Selection;
};

const ownSiblings: SiblingBlocks = {
  ends: (state) => {
    const blocks = isBlocks(state);
    return blocks && { anchor: blocks.anchorBlock, head: blocks.headBlock };
  },
  select: (doc, from, to, backward) => selectRange(doc, { from, to }, backward),
};

// The keys on selected blocks.
export function blockKeys(blocks: SiblingBlocks = ownSiblings) {
  // Shift-ArrowUp/Down: the head moves one block on, growing the selection or, on the anchor's
  // other side, shrinking it. Past the first or last block of a list or another container, the
  // container itself becomes the selected block and the head moves on from there.
  const extend =
    (direction: "up" | "down"): Command =>
    (state, dispatch) => {
      const { doc, selection } = state;
      let ends = blocks.ends(state);
      if (!ends && selection instanceof NodeSelection) {
        // A block selected as a node (the web's Escape) starts a selection of blocks; an image or
        // another object does not.
        const { node, from } = selection;
        if (node.isBlock && !node.isAtom) ends = { anchor: from, head: from };
      }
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
          const made = blocks.select(doc, range.from, range.to, shrinking === down);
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
      const ends = blocks.ends(state);
      if (!ends) return false;
      const { doc } = state;
      const down = direction === "down";
      let head = blockAt(doc, ends.head);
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
        dispatch?.(state.tr.setSelection(blocks.select(doc, from, to, false)).scrollIntoView());
        return true;
      }
    };

  // Return: the caret at the end of the anchor block's text. Never a new line in place of the
  // blocks.
  const enter: Command = (state, dispatch) => {
    const ends = blocks.ends(state);
    if (!ends) return false;
    const { from, to } = blockAt(state.doc, ends.anchor);
    const caret = Selection.findFrom(state.doc.resolve(to), -1, true);
    if (caret && caret.from > from) dispatch?.(state.tr.setSelection(caret).scrollIntoView());
    return true;
  };

  // Backspace and Delete: the blocks go, and a list all of whose items went.
  const remove: Command = (state, dispatch) => {
    if (!blocks.ends(state)) return false;
    const { from, to } = state.selection;
    dispatch?.(state.tr.deleteRange(from, to).scrollIntoView());
    return true;
  };

  return { extend, move, enter, remove };
}

// Typing with blocks selected replaces them with a line of the text.
export function typeOverBlocks(state: EditorState, text: string) {
  const blocks = isBlocks(state);
  const textblock = state.schema.topNodeType.contentMatch.defaultType;
  if (!blocks || !textblock?.isTextblock) return null;
  const tr = state.tr.replaceWith(
    blocks.from,
    blocks.to,
    textblock.create(null, text ? state.schema.text(text) : null),
  );
  const caret = TextSelection.findFrom(tr.doc.resolve(blocks.from), 1, true);
  return caret ? tr.setSelection(TextSelection.create(tr.doc, caret.$from.end())) : tr;
}

// What a preset's block commands (`SelectedBlocks`) read of this selection.
export const blockSelection = {
  range: (state: EditorState) => {
    const blocks = isBlocks(state);
    return blocks ? { from: blocks.from, to: blocks.to } : null;
  },
  select: (doc: PMNode, from: number, to: number): Selection => {
    const $to = doc.resolve(to);
    return new BlockSelection(doc, from, to - ($to.nodeBefore?.nodeSize ?? 0));
  },
};
