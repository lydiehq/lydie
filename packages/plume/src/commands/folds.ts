// Toggles as Notion has them: a container that folds and whose first block is its line.
import { Fragment, NodeRange } from "prosemirror-model";
import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { liftTarget } from "prosemirror-transform";

import { isCell, isRow, isTable } from "../grid";
import { namesOf } from "../names";
import type { Names } from "../names";

export function command(
  names: Names,
  make: (names: Names, state: EditorState) => Transaction | null,
): Command {
  return (state, dispatch) => {
    const tr = make(names, state);
    if (!tr) return false;
    dispatch?.(tr);
    return true;
  };
}

// The toggle whose line holds the caret.
function toggleOfLine(names: Names, $pos: ResolvedPos): { node: PMNode; pos: number } | null {
  if (!$pos.parent.isTextblock || $pos.depth < 2) return null;
  const depth = $pos.depth - 1;
  const node = $pos.node(depth);
  if (!names.isToggle(node) || $pos.index(depth) !== 0) return null;
  return { node, pos: $pos.before(depth) };
}

// What Enter leaves beside a toggle: another toggle, or a paragraph beside a toggle heading.
function sibling(names: Names, schema: Schema, toggle: PMNode, content: Fragment): PMNode {
  const line = toggle.firstChild!;
  const paragraph = names.type(schema, "paragraph")!.create(null, content);
  if (names.is(line, "heading")) return paragraph;
  const attrs = {
    ...names.toggle?.attributes,
    [names.foldOf(toggle)!.attribute]: names.foldValue(toggle.type.name, false, toggle),
  };
  return toggle.type.create(attrs, [paragraph]);
}

// Enter in a toggle's line: an empty toggle becomes text; at the start of the line the toggle
// moves down below an empty one; a closed toggle starts the next toggle with the text after the
// caret, an open one goes on inside (the default split).
export function toggleEnter(names: Names, state: EditorState): Transaction | null {
  const { selection, schema } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.spec.code) return null;
  const toggle = toggleOfLine(names, $from);
  if (!toggle) return null;
  const line = $from.parent;
  if (line.content.size === 0 && toggle.node.childCount === 1) {
    const tr = state.tr.replaceWith(
      toggle.pos,
      toggle.pos + toggle.node.nodeSize,
      names.type(schema, "paragraph")!.create(),
    );
    return tr.setSelection(TextSelection.create(tr.doc, toggle.pos + 1));
  }
  if (line.content.size > 0 && $from.parentOffset === 0) {
    const empty = sibling(names, schema, toggle.node, Fragment.empty);
    const $toggle = state.doc.resolve(toggle.pos);
    const index = $toggle.index();
    if (!$toggle.parent.canReplaceWith(index, index, empty.type)) return null;
    const tr = state.tr.insert(toggle.pos, empty);
    return tr.setSelection(TextSelection.create(tr.doc, $from.pos + empty.nodeSize));
  }
  if (!names.isClosed(toggle.node)) return null;
  const next = sibling(names, schema, toggle.node, line.content.cut($from.parentOffset));
  const tr = state.tr.delete($from.pos, $from.end());
  const at = tr.mapping.map(toggle.pos + toggle.node.nodeSize);
  tr.insert(at, next);
  const caret = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, caret.$from.start()));
  return tr;
}

// Backspace at the start of a toggle's line: no longer a toggle, its blocks stay where they are.
export function toggleBackspace(names: Names, state: EditorState): Transaction | null {
  const { selection } = state;
  if (!selection.empty || selection.$from.parentOffset !== 0) return null;
  const toggle = toggleOfLine(names, selection.$from);
  if (!toggle) return null;
  const tr = state.tr.replaceWith(
    toggle.pos,
    toggle.pos + toggle.node.nodeSize,
    toggle.node.content,
  );
  return tr.setSelection(TextSelection.create(tr.doc, toggle.pos + 1));
}

// Code and math keep their own text: they are never joined with a line.
const isLine = (names: Names, node: PMNode) =>
  names.is(node, "paragraph") || names.is(node, "heading");

function canJoinLines(names: Names, line: PMNode, next: PMNode) {
  return (
    isLine(names, line) &&
    isLine(names, next) &&
    line.canReplace(line.childCount, line.childCount, next.content)
  );
}

// The end of what `node` (at `pos`) shows: its last textblock, a closed toggle's line, or the node
// itself when that is all there is to see.
function visibleEnd(names: Names, doc: PMNode, node: PMNode, pos: number): Selection {
  if (node.isTextblock) return TextSelection.create(doc, pos + node.nodeSize - 1);
  if (names.isClosed(node)) {
    const line = node.firstChild;
    return names.isToggle(node) && line?.isTextblock
      ? TextSelection.create(doc, pos + line.nodeSize)
      : NodeSelection.create(doc, pos);
  }
  const last = node.lastChild;
  if (node.isAtom || !last) return NodeSelection.create(doc, pos);
  if (isTable(node)) {
    return (
      Selection.findFrom(doc.resolve(pos + node.nodeSize - 1), -1, true) ??
      NodeSelection.create(doc, pos)
    );
  }
  return visibleEnd(names, doc, last, pos + node.nodeSize - 1 - last.nodeSize);
}

function cutBefore($pos: ResolvedPos): ResolvedPos | null {
  if ($pos.parent.type.spec.isolating) return null;
  for (let depth = $pos.depth - 1; depth >= 0; depth--) {
    if ($pos.index(depth) > 0) return $pos.doc.resolve($pos.before(depth + 1));
    if ($pos.node(depth).type.spec.isolating) return null;
  }
  return null;
}

function liftFirstBlock(tr: Transaction, containerPos: number): Transaction | null {
  const container = tr.doc.nodeAt(containerPos);
  const first = container?.firstChild;
  if (!first) return null;
  const $start = tr.doc.resolve(containerPos + 1);
  const range = $start.blockRange(tr.doc.resolve(containerPos + 1 + first.nodeSize));
  const target = range && liftTarget(range);
  return range && target != null ? tr.lift(range, target) : null;
}

// Backspace at the start of a block right after a container that folds: text joins the line shown above it,
// never two containers into one.
export function backspaceAfterFold(names: Names, state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== 0) return null;
  const $cut = cutBefore($from);
  const before = $cut?.nodeBefore;
  if (!$cut || !before || !names.mayFold(before)) return null;
  const { tr } = state;

  if ($cut.depth < $from.depth - 1) {
    const container = $from.node($cut.depth + 1);
    if (!names.mayFold(container) && !names.is(container, "quote")) return null;
    return liftFirstBlock(tr, $cut.pos);
  }

  const block = $from.parent;
  const start = $from.before();
  const end = visibleEnd(names, state.doc, before, $cut.pos - before.nodeSize);
  const line = end instanceof TextSelection ? end.$from.parent : null;
  if (line && canJoinLines(names, line, block)) {
    tr.delete(start, start + block.nodeSize).insert(end.from, block.content);
    return tr.setSelection(TextSelection.create(tr.doc, end.from));
  }
  if (block.content.size === 0) tr.delete(start, start + block.nodeSize);
  return tr.setSelection(end.map(tr.doc, tr.mapping));
}

// Delete at the end of such a container's last line (or a closed toggle's line), or before a toggle.
export function deleteAtFoldEdge(names: Names, state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.pos !== $from.end()) return null;

  let hidden = false;
  let $cut: ResolvedPos | null = null;
  for (let depth = $from.depth - 1; depth >= 0; depth--) {
    const parent = $from.node(depth);
    const index = $from.index(depth);
    if (index < parent.childCount - 1) {
      // What follows a closed toggle's line is hidden: look past the toggle.
      if (names.isToggle(parent) && names.isClosed(parent) && index === 0) hidden = true;
      else {
        $cut = $from.doc.resolve($from.after(depth + 1));
        break;
      }
    }
    if (parent.type.spec.isolating) break;
  }

  const after = $cut?.nodeAfter;
  if (!$cut || !after) return hidden ? state.tr : null;
  if (!hidden && !names.mayFold($cut.nodeBefore)) {
    // ProseMirror would lift a toggle's line out and make the next block its line.
    if (!names.isToggle(after) || $from.parent.content.size === 0) return null;
  }
  const { tr } = state;

  if (names.isToggle(after))
    return tr.replaceWith($cut.pos, $cut.pos + after.nodeSize, after.content);
  if (after.isTextblock) {
    const block = $from.parent;
    if (canJoinLines(names, block, after) || after.content.size === 0) {
      tr.delete($cut.pos, $cut.pos + after.nodeSize).insert($from.pos, after.content);
      return tr.setSelection(TextSelection.create(tr.doc, $from.pos));
    }
  }
  if (names.mayFold(after) || names.is(after, "quote")) {
    const lifted = liftFirstBlock(tr, $cut.pos);
    if (lifted) return lifted;
  }
  return tr.setSelection(NodeSelection.create(tr.doc, $cut.pos));
}

// Blocks whose first child is their line: a caret on that line stands for the whole block.
const lineOwner = (names: Names, node: PMNode) =>
  names.isToggle(node) || names.isItem(node) || names.is(node, "quote");

// The sibling blocks the selection stands for, or null where Tab keeps another meaning.
function selectedBlocks(names: Names, state: EditorState): NodeRange | null {
  const { selection } = state;
  const { $from, $to } = selection;
  if (selection instanceof NodeSelection) {
    if (selection.node.isInline) return null;
  } else if (selection instanceof TextSelection) {
    if ($from.parent === $to.parent && !isLine(names, $from.parent)) return null;
  } else {
    return null;
  }
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (isTable(node) || isRow(node) || isCell(node)) return null;
  }
  let range = $from.blockRange($to);
  while (range && range.startIndex === 0 && range.depth > 0 && lineOwner(names, range.parent)) {
    range = new NodeRange(range.$from, range.$to, range.depth - 1);
  }
  if (!range || names.is(range.parent, "columnList")) return null;
  for (let index = range.startIndex; index < range.endIndex; index++) {
    if (names.is(range.parent.child(index), "columnList")) return null;
  }
  return range;
}

function shifted(state: EditorState, tr: Transaction, shift: number) {
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    return tr.setSelection(NodeSelection.create(tr.doc, selection.from + shift));
  }
  return tr.setSelection(
    TextSelection.create(tr.doc, selection.anchor + shift, selection.head + shift),
  );
}

// Tab on blocks right after a toggle moves them into it, at the end, and opens it.
export function indentIntoToggle(names: Names, state: EditorState): Transaction | null {
  const range = selectedBlocks(names, state);
  if (!range) return null;
  const { parent, start, end, startIndex, endIndex, depth, $from } = range;
  const tr = state.tr;
  let toggle: PMNode;
  let togglePos: number;
  let shift: number;
  const moved = state.doc.slice(start, end).content;
  if (names.isList(parent)) {
    // A later item nests under the item above it; the first goes into a toggle before its list.
    if (startIndex > 0 || depth === 0) return null;
    const index = $from.index(depth - 1);
    const prev = index > 0 ? $from.node(depth - 1).child(index - 1) : null;
    if (!prev || !names.isToggle(prev)) return null;
    const listPos = $from.before(depth);
    toggle = prev;
    togglePos = listPos - prev.nodeSize;
    if (endIndex === parent.childCount) tr.delete(listPos, listPos + parent.nodeSize);
    else tr.delete(start, end);
    if (prev.lastChild!.type === parent.type) {
      tr.insert(listPos - 2, moved);
      shift = listPos - 2 - start;
    } else {
      tr.insert(listPos - 1, parent.type.create(parent.attrs, moved));
      shift = listPos - start;
    }
  } else {
    const prev = startIndex > 0 ? parent.child(startIndex - 1) : null;
    if (!prev || !names.isToggle(prev)) return null;
    toggle = prev;
    togglePos = start - prev.nodeSize;
    tr.delete(start, end);
    tr.insert(start - 1, moved);
    shift = -1;
  }
  if (names.isClosed(toggle)) {
    tr.setNodeMarkup(togglePos, undefined, names.folded(toggle, true));
  }
  return shifted(state, tr, shift);
}

// Shift-Tab on blocks under a toggle's line moves them to just after the toggle.
export function outdentFromToggle(names: Names, state: EditorState): Transaction | null {
  const range = selectedBlocks(names, state);
  if (!range || !names.isToggle(range.parent) || range.startIndex === 0) return null;
  const { parent, start, end, depth, $from } = range;
  const after = $from.before(depth) + parent.nodeSize;
  const tr = state.tr.insert(after, state.doc.slice(start, end).content).delete(start, end);
  return shifted(state, tr, after - end);
}

// The outermost closed container that hides `$pos`, by its depth; 0 when it can be seen.
function hiddenAt(names: Names, $pos: ResolvedPos): number {
  for (let depth = 1; depth < $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (names.isClosed(node) && (!names.isToggle(node) || $pos.index(depth) > 0)) return depth;
  }
  return 0;
}

// The caret in what a container closed by its marker hides has nowhere to be drawn: it goes to the
// nearest text in view after the container, or before it when there is none. A toggle has a line to
// go to (`caretOutOfFolds`).
export function caretOutOf(tr: Transaction, pos: number): Transaction {
  const { doc, selection } = tr;
  const names = namesOf(doc.type.schema);
  const node = doc.nodeAt(pos);
  if (!node || names.isToggle(node)) return tr;
  const end = pos + node.nodeSize;
  const { from, to } = selection;
  if (to <= pos || from >= end || (from <= pos && to >= end)) return tr;
  const inView = (start: number, dir: 1 | -1) => {
    let found = Selection.findFrom(doc.resolve(start), dir, true);
    for (let depth; found && (depth = hiddenAt(names, found.$head));) {
      const { $head } = found;
      const edge = dir > 0 ? $head.after(depth) : $head.before(depth);
      found = Selection.findFrom(doc.resolve(edge), dir, true);
    }
    return found;
  };
  const outside = inView(end, 1) ?? inView(pos, -1);
  return outside ? tr.setSelection(outside) : tr;
}

// Opens or closes the container that folds at `pos`.
export const setFold =
  (names: Names, pos: number | null, open: boolean): Command =>
  (state, dispatch) => {
    const node = pos === null ? null : state.doc.nodeAt(pos);
    const fold = names.foldOf(node);
    if (pos === null || !node || !fold) return false;
    const value = names.foldValue(node.type.name, open, node);
    dispatch?.(state.tr.setNodeAttribute(pos, fold.attribute, value));
    return true;
  };
