import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { Selection, TextSelection } from "prosemirror-state";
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

  // The sibling blocks the two positions are in: the block itself when both are in one.
  static around(doc: PMNode, a: number, b: number): BlockSelection | null {
    const $a = doc.resolve(a);
    const $b = doc.resolve(b);
    let depth = $a.sharedDepth(b);
    if (depth === $a.depth && depth === $b.depth && $a.parent.isTextblock) depth--;
    // A list item's first line stands for the item, as its handle does.
    while (depth > 0 && $a.index(depth) === 0 && ITEMS.has($a.node(depth).type.name)) depth--;
    if (depth < 0) return null;
    const parent = $a.node(depth);
    if (parent.inlineContent) return null;
    const first = $a.index(depth);
    const last = $b.index(depth);
    if (first >= parent.childCount || last >= parent.childCount) return null;
    return new BlockSelection(doc, $a.posAtIndex(first, depth), $b.posAtIndex(last, depth));
  }
}

BlockSelection.prototype.visible = false;
Selection.jsonID("plumeBlocks", BlockSelection);

const ITEMS = new Set(["listItem", "taskItem"]);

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

function sibling($block: ResolvedPos, direction: "up" | "down"): number | null {
  if (direction === "up") {
    const before = $block.nodeBefore;
    return before ? $block.pos - before.nodeSize : null;
  }
  const after = $block.nodeAfter!;
  const next = $block.pos + after.nodeSize;
  return next < $block.end() ? next : null;
}

// Shift-ArrowUp/Down: the head block moves to its sibling, so the selection grows from the
// anchor block or shrinks back to it.
export const extendBlocks =
  (direction: "up" | "down"): Command =>
  (state, dispatch) => {
    const blocks = isBlocks(state);
    if (!blocks) return false;
    const next = sibling(state.doc.resolve(blocks.headBlock), direction);
    if (next !== null) {
      dispatch?.(state.tr.setSelection(new BlockSelection(state.doc, blocks.anchorBlock, next)));
    }
    return true;
  };

// ArrowUp/Down with blocks selected: the block beside the head block alone.
export const moveBlockSelection =
  (direction: "up" | "down"): Command =>
  (state, dispatch) => {
    const blocks = isBlocks(state);
    if (!blocks) return false;
    const next = sibling(state.doc.resolve(blocks.headBlock), direction) ?? blocks.headBlock;
    dispatch?.(state.tr.setSelection(new BlockSelection(state.doc, next, next)));
    return true;
  };

// Return with blocks selected: the caret at the end of the anchor block.
export const enterBlocks: Command = (state, dispatch) => {
  const blocks = isBlocks(state);
  if (!blocks) return false;
  const end = blocks.anchorBlock + state.doc.nodeAt(blocks.anchorBlock)!.nodeSize;
  const caret = Selection.findFrom(state.doc.resolve(end), -1, true);
  if (caret) dispatch?.(state.tr.setSelection(caret));
  return true;
};

// Backspace and Delete with blocks selected: the blocks go (a container left empty with them).
export const deleteBlocks: Command = (state, dispatch) => {
  if (!isBlocks(state)) return false;
  dispatch?.(state.tr.deleteSelection());
  return true;
};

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
