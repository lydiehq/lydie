// TipTap's block toggles, as the web's `/` menu, toolbar and keys have always run them.
import { lift, wrapIn } from "prosemirror-commands";
import { Fragment } from "prosemirror-model";
import type { Attrs, Node as PMNode, NodeType } from "prosemirror-model";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { canJoin } from "prosemirror-transform";

import { orAfterClearing } from "../clear-nodes";
import { takesBlock } from "../grid";
import type { Names } from "../names";
import { caretAfterBlock } from "./basics";

// TipTap's isNodeActive: whether nodes of `type` hold the caret, or cover the whole selection.
export function covers(state: EditorState, type: NodeType, attrs: Attrs = {}): boolean {
  const matches = (node: PMNode) =>
    node.type === type && Object.keys(attrs).every((name) => node.attrs[name] === attrs[name]);
  const { $from, from, to, empty } = state.selection;
  if (empty) {
    for (let depth = $from.depth; depth > 0; depth--) if (matches($from.node(depth))) return true;
    return false;
  }
  let covered = 0;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (matches(node)) covered += Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
    return !node.isTextblock;
  });
  return covered >= to - from;
}

export const toggleTextblock =
  (type: NodeType, on: Command, off: Command, attrs?: Attrs): Command =>
  (state, dispatch) =>
    (covers(state, type, attrs) ? off : on)(state, dispatch);

export const toggleQuote =
  (type: NodeType): Command =>
  (state, dispatch) =>
    (covers(state, type) ? lift : wrapIn(type))(state, dispatch);

function listAround(names: Names, state: { selection: EditorState["selection"] }, type?: NodeType) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (type ? node.type === type : names.isList(node))
      return { node, depth, pos: $from.before(depth) };
  }
  return null;
}

// A list made beside one of its kind becomes part of it.
function joinNeighbours(names: Names, tr: Transaction, type: NodeType) {
  const made = listAround(names, tr, type);
  if (made && tr.doc.resolve(made.pos).nodeBefore?.type === type && canJoin(tr.doc, made.pos)) {
    tr.join(made.pos);
  }
  const joined = listAround(names, tr, type);
  const end = joined ? joined.pos + joined.node.nodeSize : null;
  if (end !== null && tr.doc.resolve(end).nodeAfter?.type === type && canJoin(tr.doc, end)) {
    tr.join(end);
  }
}

// The items of a list as items of another type, the lists nested in them too. An item whose
// blocks the type does not hold together (a heading, then text) becomes several; null when one of
// them fits in none.
function convertItems(
  names: Names,
  source: PMNode,
  list: NodeType,
  item: NodeType,
): PMNode[] | null {
  const items: PMNode[] = [];
  for (const child of source.children) {
    let held: PMNode[] = [];
    const fits = (blocks: PMNode[]) => item.validContent(Fragment.from(blocks));
    const flush = () => {
      if (held.length) items.push(item.create(null, held));
      held = [];
    };
    for (const block of child.children) {
      const nested = names.isList(block) ? convertItems(names, block, list, item) : null;
      if (names.isList(block) && !nested) return null;
      const next = nested ? list.create(block.attrs, nested) : block;
      if (fits([...held, next])) {
        held.push(next);
        continue;
      }
      flush();
      if (nested) items.push(...nested);
      else if (fits([next])) held.push(next);
      else return null;
    }
    flush();
  }
  return items;
}

export function switchList(names: Names, list: NodeType, item: NodeType): Command {
  const wrap = orAfterClearing(wrapInList(list));
  return (state, dispatch) => {
    const { selection } = state;
    const range = selection.$from.blockRange(selection.$to);
    if (!range) return false;
    const around = listAround(names, state);
    if (!around || range.depth < 1 || range.depth - around.depth > 1) {
      return wrap(
        state,
        dispatch &&
          ((tr) => {
            joinNeighbours(names, tr, list);
            dispatch(tr);
          }),
      );
    }
    if (around.node.type === list) return liftListItem(item)(state, dispatch);
    const { tr } = state;
    if (list.validContent(around.node.content)) {
      if (!dispatch) return true;
      tr.setNodeMarkup(around.pos, list);
    } else {
      const items = convertItems(names, around.node, list, item);
      if (!items) return false;
      if (!dispatch) return true;
      const next = list.create(null, items);
      tr.replaceWith(around.pos, around.pos + around.node.nodeSize, next);
      // The new list has the same shape, so every position inside it still holds.
      if (selection instanceof TextSelection) {
        tr.setSelection(TextSelection.create(tr.doc, selection.anchor, selection.head));
      } else if (selection instanceof NodeSelection) {
        tr.setSelection(NodeSelection.create(tr.doc, selection.from));
      }
    }
    joinNeighbours(names, tr, list);
    dispatch(tr);
    return true;
  };
}

// TipTap's setHorizontalRule: at the start of a line the rule goes above it, in an empty line in
// its place, and the caret goes into the block after it.
export function insertAtLine(type: NodeType): Command {
  return (state, dispatch) => {
    const { selection } = state;
    const { $from } = selection;
    if (selection instanceof NodeSelection) {
      const index = $from.index();
      if (!$from.parent.canReplaceWith(index, index + 1, type)) return false;
    } else {
      let depth = $from.depth;
      while (depth >= 0 && !$from.node(depth).contentMatchAt($from.index(depth)).matchType(type))
        depth--;
      if (depth < 0 || !takesBlock($from, type)) return false;
    }
    if (!dispatch) return true;
    let from = selection instanceof NodeSelection ? selection.to : selection.from;
    let { to } = selection;
    const $at = state.doc.resolve(from);
    if ($at.parent.isTextblock) {
      const empty = $at.parent.childCount === 0;
      if (empty && from === to && !$at.parent.type.spec.code) {
        from -= 1;
        to += 1;
      } else if (!empty && $at.parentOffset === 0) {
        from -= 1;
      }
    }
    dispatch(caretAfterBlock(state.tr.replaceWith(from, to, type.create())).scrollIntoView());
    return true;
  };
}
