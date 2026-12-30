// Below a container's last block there is always somewhere to type, as in Notion. A code or math block, an object or a folded callout ends in no line that
// Return leads out of: ArrowDown or ArrowRight out of it, when it is the last block of its
// container, stops in an empty paragraph added at the container's end. The paragraph is no undo
// step, and goes again when the caret leaves it unused.
import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { Command, EditorState } from "prosemirror-state";

import { isRow, isTable } from "../grid";
import type { Names } from "../names";

function closedAtEnd(names: Names, node: PMNode): boolean {
  if (!node.isBlock) return false;
  if (node.isTextblock) return node.type.spec.code === true;
  return node.isAtom || isTable(node) || names.is(node, "columnList") || names.isClosed(node);
}

function takesParagraphAtEnd(names: Names, node: PMNode) {
  const paragraph = names.type(node.type.schema, "paragraph");
  return (
    !names.isClosed(node) &&
    paragraph !== undefined &&
    node.canReplaceWith(node.childCount, node.childCount, paragraph)
  );
}

// Where the paragraph goes: the end of the container whose last block the selection is in.
function stopBelow(names: Names, state: EditorState, vertical: boolean): number | null {
  const { selection } = state;
  let $pos;
  let depth;
  let block: PMNode;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    $pos = selection.$from;
    depth = $pos.depth + 1;
    block = selection.node;
  } else if (selection instanceof TextSelection && selection.empty) {
    $pos = selection.$head;
    // An adapter sends ArrowDown only from a block's last line; ArrowRight counts at its end.
    if (!$pos.parent.isTextblock) return null;
    if (!vertical && $pos.parentOffset !== $pos.parent.content.size) return null;
    depth = $pos.depth;
    block = $pos.parent;
  } else {
    return null;
  }
  for (; depth > 1; depth--) {
    const parent = $pos.node(depth - 1);
    const index = $pos.index(depth - 1);
    if (index < parent.childCount - 1) {
      const row = isRow(parent);
      const stillAtEnd = (vertical && row) || (index === 0 && names.isClosed(parent));
      if (!stillAtEnd) return null;
    } else if (closedAtEnd(names, block) && takesParagraphAtEnd(names, parent)) {
      return $pos.end(depth - 1);
    }
    block = parent;
  }
  return null;
}

type Pending = { pos: number } | null;

const caretBelowKey = new PluginKey<Pending>("plumeCaretBelow");

// The ends of the containers around `pos`, innermost first, whose last block the caret cannot get
// below: where a click under that block adds a line.
export function closedEnds(names: Names, doc: PMNode, pos: number): number[] {
  const $pos = doc.resolve(pos);
  const ends: number[] = [];
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const container = $pos.node(depth);
    const last = container.lastChild;
    if (last && closedAtEnd(names, last) && takesParagraphAtEnd(names, container))
      ends.push($pos.end(depth));
  }
  return ends;
}

export const lineBelow =
  (names: Names, vertical: boolean): Command =>
  (state, dispatch) =>
    lineAt(names, stopBelow(names, state, vertical))(state, dispatch);

export function lineAt(names: Names, pos: number | null): Command {
  return (state, dispatch) => {
    const paragraph = names.type(state.schema, "paragraph");
    if (pos === null || !paragraph) return false;
    const $pos = state.doc.resolve(pos);
    if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), paragraph)) return false;
    if (dispatch) {
      const tr = state.tr.insert(pos, paragraph.create());
      const pending: Pending = { pos };
      dispatch(
        tr
          .setSelection(TextSelection.create(tr.doc, pos + 1))
          .setMeta(caretBelowKey, pending)
          .setMeta("addToHistory", false)
          .scrollIntoView(),
      );
    }
    return true;
  };
}

// The paragraph `lineBelow` added, until it is typed in or the caret leaves it.
export function unusedLineBelow(names: Names): Plugin {
  return new Plugin<Pending>({
    key: caretBelowKey,
    state: {
      init: () => null,
      apply(tr, pending, _old, state) {
        const meta = tr.getMeta(caretBelowKey) as Pending | undefined;
        if (meta !== undefined) return meta;
        if (!pending) return null;
        const pos = tr.mapping.map(pending.pos);
        const node = state.doc.nodeAt(pos);
        // Typed into (or gone): it is the person's now.
        if (!node || !names.is(node, "paragraph") || node.content.size > 0) return null;
        return { pos };
      },
    },
    appendTransaction(_transactions, _old, state) {
      const pending = caretBelowKey.getState(state);
      if (!pending) return null;
      const { from, to } = state.selection;
      const inside = pending.pos + 1;
      if (from <= inside && to >= inside) return null;
      const gone: Pending = null;
      const tr = state.tr.setMeta(caretBelowKey, gone).setMeta("addToHistory", false);
      // A container left with only this paragraph keeps it: it needs a block.
      if (state.doc.resolve(pending.pos).parent.childCount > 1) {
        tr.delete(pending.pos, pending.pos + 2);
      }
      return tr;
    },
  });
}
