// Keys that need no view: lists, quotes, code blocks, tabs, block shortcuts.
import {
  exitCode,
  joinBackward,
  joinTextblockBackward,
  joinTextblockForward,
  lift,
  setBlockType,
} from "prosemirror-commands";
import { Fragment, Slice } from "prosemirror-model";
import type { MarkType, Node as PMNode, NodeType, ResolvedPos, Schema } from "prosemirror-model";
import { liftListItem, sinkListItem } from "prosemirror-schema-list";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { joinPoint, liftTarget, Mapping } from "prosemirror-transform";

import { blocksBetween } from "../block-selection";
import { copiesOf } from "../copy-of";
import { cellAllows, isTable } from "../grid";
import { stateAfter } from "../hypothetical";
import type { Names, NodeRole } from "../names";
import { request } from "../requests";
import { hiddenIn } from "./behaviours";
import { turnInto, turnIntoTargets } from "./turn-into";
import type { TurnIntoType } from "./turn-into";

const TAB = "\t";

// Runs `next` after what `tr` already holds, adding its steps and selection to `tr`.
function then(state: EditorState, tr: Transaction, next: Command): boolean {
  return next(stateAfter(state, tr), (more) => {
    for (const step of more.steps) tr.step(step);
    if (more.selectionSet) tr.setSelection(more.selection.map(tr.doc, new Mapping()));
  });
}

function inside(state: EditorState, type: NodeType | undefined) {
  if (!type) return false;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--)
    if ($from.node(depth).type === type) return true;
  return false;
}

// TipTap's clearNodes for a caret: the block out of what wraps it, as a paragraph.
function clearNodes(names: Names, state: EditorState, dispatch?: (tr: Transaction) => void) {
  const paragraph = names.type(state.schema, "paragraph");
  if (!paragraph) return false;
  const tr = state.tr;
  const range = state.selection.$from.blockRange();
  const target = range && liftTarget(range);
  if (range && target !== null && target !== undefined) tr.lift(range, target);
  const pos = tr.selection.$from.before();
  const block = tr.doc.nodeAt(pos);
  if (block && block.type !== paragraph) tr.setNodeMarkup(pos, paragraph);
  dispatch?.(tr);
  return true;
}

// A code block that is empty, or the first block of the document, becomes a paragraph.
export const codeBlockBackspace =
  (names: Names): Command =>
  (state, dispatch) => {
    const { empty, $anchor } = state.selection;
    if (!empty || !names.is($anchor.parent, "codeBlock")) return false;
    if ($anchor.pos !== 1 && $anchor.parent.textContent.length) return false;
    return clearNodes(names, state, dispatch);
  };

// An empty heading (or other textblock) at the start of the document becomes a paragraph.
export const clearFirstBlock =
  (names: Names): Command =>
  (state, dispatch) => {
    const { empty, $anchor } = state.selection;
    const { pos, parent } = $anchor;
    if (!empty || !parent.isTextblock || parent.textContent.length) return false;
    if (names.is(parent, "paragraph")) return false;
    const $parent = pos > 0 ? state.doc.resolve(pos - 1) : $anchor;
    const isolating = $parent.parent.type.spec.isolating;
    const atStart =
      isolating && $parent.parent.childCount === 1
        ? pos - $anchor.parentOffset === pos
        : Selection.atStart(state.doc).from === pos;
    return atStart && clearNodes(names, state, dispatch);
  };

// Three Returns at the end of a code block leave it.
export const codeBlockExit =
  (names: Names): Command =>
  (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || !names.is($from.parent, "codeBlock")) return false;
    if ($from.parentOffset !== $from.parent.content.size) return false;
    if (!$from.parent.textContent.endsWith("\n\n")) return false;
    const tr = state.tr.delete($from.pos - 2, $from.pos);
    if (!then(state, tr, exitCode)) return false;
    dispatch?.(tr);
    return true;
  };

// ArrowDown at the end of a code or math block leaves it: onto the block after, or a new line
// when it is the last block in its container.
export const codeBlockArrowDown: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || !$from.parent.type.spec.code) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  const after = $from.after();
  if (state.doc.nodeAt(after)) {
    dispatch?.(state.tr.setSelection(Selection.near(state.doc.resolve(after))));
    return true;
  }
  return exitCode(state, dispatch);
};

// An arrow that would put the caret in a closed toggle's hidden blocks: down (right) past the
// toggle, up (left) to the end of its line, as the web skips them. Up and down come from a
// block's first or last line; left and right (`edge`) only from its start or end.
export function arrowPastFolds(names: Names, direction: 1 | -1, edge: boolean): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!(selection instanceof TextSelection) || !selection.empty) return false;
    const { $from } = selection;
    if (!$from.parent.isTextblock) return false;
    const end = direction > 0 ? $from.parent.content.size : 0;
    if (edge && $from.parentOffset !== end) return false;
    const beyond = state.doc.resolve(direction > 0 ? $from.after() : $from.before());
    const next = TextSelection.findFrom(beyond, direction, true);
    const toggle = next ? hiddenIn(names, next.$from) : null;
    if (toggle === null) return false;
    const node = state.doc.nodeAt(toggle)!;
    const target =
      direction > 0
        ? Selection.findFrom(state.doc.resolve(toggle + node.nodeSize), 1, true)
        : TextSelection.findFrom(state.doc.resolve(toggle + 1), 1, true)?.$from;
    // Nothing past the toggle: the caret stays, and the key is still taken.
    if (!target) return true;
    const caret =
      target instanceof Selection ? target : TextSelection.create(state.doc, target.end());
    dispatch?.(state.tr.setSelection(caret));
    return true;
  };
}

export const codeBlockArrowUp =
  (names: Names): Command =>
  (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || !names.is($from.parent, "codeBlock") || $from.parentOffset !== 0) return false;
    const before = $from.before();
    const paragraph = names.type(state.schema, "paragraph");
    if (before > 0 || !paragraph) return false;
    if (dispatch) {
      const tr = state.tr.insert(before, paragraph.create());
      dispatch(tr.setSelection(TextSelection.create(tr.doc, before + 1)));
    }
    return true;
  };

// TipTap's list keymap: Backspace at the start of a block right after a list joins it to the
// list's last line; at the start of an item's first line the item is lifted.
export function listBackspace(names: Names, schema: Schema): Command {
  const lists: [NodeType | undefined, NodeRole[]][] = [
    [names.type(schema, "listItem"), ["bulletList", "orderedList"]],
    [names.type(schema, "taskItem"), ["taskList"]],
  ];
  return (state, dispatch) => {
    if (!state.selection.empty) return false;
    for (const [item, wrappers] of lists) {
      if (!item) continue;
      const { $anchor } = state.selection;
      const active = inside(state, item);
      const previous = state.doc.resolve(Math.max(0, $anchor.pos - 2)).node();
      if (!active && wrappers.some((role) => names.is(previous, role))) {
        const $list = state.doc.resolve($anchor.before() - 1);
        let last = -1;
        $list.node().descendants((node, pos) => {
          if (node.type === item) last = pos;
        });
        if (last < 0) continue;
        const target = state.doc.resolve($list.start() + last + 1).end();
        const tr = state.tr
          .delete($anchor.before(), $anchor.after())
          .insert(target, $anchor.parent);
        tr.setSelection(TextSelection.create(tr.doc, target + 1));
        then(state, tr, joinTextblockBackward);
        dispatch?.(tr);
        return true;
      }
      if (!active || $anchor.parentOffset !== 0) continue;
      const depth = $anchor.depth - 1;
      if ($anchor.node(depth).type !== item || $anchor.index(depth) !== 0) continue;
      if (liftListItem(item)(state, dispatch)) return true;
    }
    return false;
  };
}

// TipTap's Delete at the end of an item whose nested list has an item with blocks of its own
// (a branch): the nested list's items move up into this list, after this item, as ProseMirror's
// join cannot restructure them.
export function hoistBranchingList(names: Names, schema: Schema): Command {
  const kinds: [NodeType | undefined, NodeRole[]][] = [
    [names.type(schema, "listItem"), ["bulletList", "orderedList"]],
    [names.type(schema, "taskItem"), ["taskList"]],
  ];
  return (state, dispatch) => {
    const { selection } = state;
    const { $from } = selection;
    if (!selection.empty || !$from.parent.isTextblock) return false;
    if ($from.parentOffset !== $from.parent.content.size) return false;
    for (const [item, wrappers] of kinds) {
      if (!item) continue;
      const depth = itemDepth($from, item);
      if (depth === null) continue;
      const listItem = $from.node(depth);
      const index = $from.index(depth);
      if (index + 1 >= listItem.childCount) continue;
      const nested = listItem.child(index + 1);
      if (!wrappers.some((role) => names.is(nested, role))) continue;
      let branching = false;
      nested.forEach((child) => {
        if (child.type === item && child.childCount > 1) branching = true;
      });
      if (!branching) continue;
      const nestedPos = $from.after();
      if (state.doc.nodeAt(nestedPos) !== nested || nested.childCount === 0) continue;
      if (dispatch) {
        const items: PMNode[] = [];
        nested.forEach((child) => items.push(child));
        const tr = state.tr.delete(nestedPos, nestedPos + nested.nodeSize);
        tr.insert(tr.mapping.map($from.after(depth)), Fragment.from(items));
        dispatch(tr.setSelection(selection.map(tr.doc, tr.mapping)));
      }
      return true;
    }
    return false;
  };
}

// TipTap's list keymap for Delete at the end of an item: the next item's line joins this one
// (a nested list's first item when it is deeper, the outer list's next line when it is higher).
export function listDelete(names: Names, schema: Schema): Command {
  const items = [names.type(schema, "listItem"), names.type(schema, "taskItem")].filter(
    (type) => type !== undefined,
  );
  return (state, dispatch) => {
    const { selection } = state;
    if (!selection.empty) return false;
    for (const item of items) {
      const depth = itemDepth(selection.$from, item);
      if (depth === null) continue;
      const { $from } = selection;
      if ($from.pos + 1 !== $from.end(depth)) continue;
      const next = nextItemDepth(state, $from, item);
      if (next !== null && next > depth) {
        const tr = state.tr.setSelection(TextSelection.create(state.doc, $from.pos + 4));
        if (!then(state, tr, lift) || !then(state, tr, joinBackward)) continue;
        dispatch?.(tr);
        return true;
      }
      if (next !== null && next < depth) return joinTextblockForward(state, dispatch);
      if (joinItemForward(state, dispatch)) return true;
    }
    return false;
  };
}

function itemDepth($pos: ResolvedPos, item: NodeType): number | null {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type === item) return depth;
  return null;
}

// TipTap's getNextListDepth: the depth of the item just past the end of this one.
function nextItemDepth(state: EditorState, $from: ResolvedPos, item: NodeType): number | null {
  const at = $from.pos + 3;
  if (at > state.doc.content.size) return null;
  return itemDepth(state.doc.resolve(at), item);
}

// TipTap's joinItemForward.
const joinItemForward: Command = (state, dispatch) => {
  try {
    const point = joinPoint(state.doc, state.selection.$from.pos, 1);
    if (point === null || point === undefined) return false;
    const $point = state.doc.resolve(point);
    const { nodeBefore, nodeAfter } = $point;
    if (!nodeBefore || !nodeAfter) return false;
    if (nodeBefore.type.spec.isolating || nodeAfter.type.spec.isolating) return false;
    const tr = state.tr.join(point, 2);
    dispatch?.(tr);
    return true;
  } catch {
    return false;
  }
};

// TipTap's blockquote Backspace: a quote's later block leaves it, and a line after a quote joins
// the quote's last line.
export const quoteBackspace =
  (names: Names): Command =>
  (state, dispatch) => {
    const { selection } = state;
    if (!selection.empty) return false;
    const { $from } = selection;
    if ($from.parentOffset !== 0) return false;
    const parentDepth = $from.depth - 1;
    if (parentDepth < 0) return false;
    const parent = $from.node(parentDepth);
    const index = $from.index(parentDepth);
    if (index === 0) return false;
    if (names.is(parent, "quote")) return lift(state, dispatch);
    const previous = parent.child(index - 1);
    if (!names.is(previous, "quote") || !previous.lastChild?.isTextblock) return false;
    if (dispatch) {
      const target = $from.before() - 2;
      const tr = state.tr.replace(target, $from.after(), new Slice($from.parent.content, 0, 0));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, target)));
    }
    return true;
  };

function itemType(names: Names, state: EditorState): NodeType | null {
  const taskItem = names.type(state.schema, "taskItem");
  const listItem = names.type(state.schema, "listItem");
  if (inside(state, taskItem)) return taskItem!;
  if (inside(state, listItem)) return listItem!;
  return null;
}

function inTable(state: EditorState) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (isTable($from.node(depth))) return true;
  }
  return false;
}

// Tab on a selected node never types over it: a list item moves and stays selected, an inline
// node gets the tab after it, any other block stays as it is.
function tabOnSelectedNode(names: Names, outdent: boolean): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!(selection instanceof NodeSelection)) return false;
    const { node, from, to } = selection;
    if (node.isInline) {
      if (outdent) return false;
      const tr = state.tr.insertText(TAB, to);
      dispatch?.(tr.setSelection(TextSelection.create(tr.doc, to + TAB.length)));
      return true;
    }
    const type = node.type;
    if (names.isItem(node)) {
      const caret = stateAfter(
        state,
        state.tr.setSelection(Selection.near(state.doc.resolve(from + 1))),
      );
      let moved: Transaction | null = null;
      (outdent ? liftListItem(type) : sinkListItem(type))(caret, (tr) => (moved = tr));
      if (moved) {
        const tr = state.tr;
        for (const step of (moved as Transaction).steps) tr.step(step);
        const $caret = tr.doc.resolve(tr.mapping.map(from + 1));
        for (let depth = $caret.depth; depth > 0; depth--) {
          if ($caret.node(depth).type === type) {
            tr.setSelection(NodeSelection.create(tr.doc, $caret.before(depth)));
            break;
          }
        }
        dispatch?.(tr);
      }
      return moved !== null || !outdent;
    }
    return !outdent;
  };
}

// A selection of whole blocks the preset does not know (the web's block selection, a selected
// table): which blocks it holds, and how to select blocks that way again after moving them.
export type SelectedBlocks = {
  range(state: EditorState): { from: number; to: number } | null;
  select(doc: PMNode, from: number, to: number): Selection;
};

// Tab and Shift-Tab on selected blocks: list items nest or lift, and the blocks stay selected;
// nothing ever types over them.
export function tabOnBlocks(names: Names, blocks: SelectedBlocks, outdent: boolean): Command {
  return (state, dispatch) => {
    const range = blocks.range(state);
    if (!range) return false;
    // Tab on a selected table goes into its first cell, as the web's did.
    const single = state.doc.nodeAt(range.from);
    if (!outdent && single && isTable(single) && range.from + single.nodeSize === range.to) {
      dispatch?.(state.tr.setSelection(Selection.near(state.doc.resolve(range.from + 1))));
      return true;
    }
    const item = (() => {
      const node = state.doc.nodeAt(range.from);
      const inner = node && state.doc.resolve(range.from + 1);
      return inner
        ? itemType(names, stateAfter(state, state.tr.setSelection(Selection.near(inner))))
        : null;
    })();
    // With nothing to nest or lift the key is still taken, as the web editor took it.
    if (!item) return true;
    const inside = TextSelection.between(
      state.doc.resolve(range.from + 1),
      state.doc.resolve(range.to - 1),
    );
    let moved: Transaction | null = null;
    const command = outdent ? liftListItem(item) : sinkListItem(item);
    command(stateAfter(state, state.tr.setSelection(inside)), (tr) => (moved = tr));
    if (!moved) return true;
    if (dispatch) {
      const tr = state.tr;
      for (const step of (moved as Transaction).steps) tr.step(step);
      const from = tr.mapping.map(range.from + 1, 1);
      const to = tr.mapping.map(range.to - 1, -1);
      const $from = tr.doc.resolve(from);
      const $to = tr.doc.resolve(to);
      const depth = $from.sharedDepth(to);
      const start = depth > 0 ? $from.before(Math.max(1, itemDepthOf($from, item) ?? depth)) : from;
      const end = depth > 0 ? $to.after(Math.max(1, itemDepthOf($to, item) ?? depth)) : to;
      // Items of two depths come out as blocks of different parents: what holds them all.
      const held = areSiblings(tr.doc, start, end)
        ? { from: start, to: end }
        : (blocksBetween(tr.doc, from, to) ?? { from: 0, to: tr.doc.content.size });
      dispatch(tr.setSelection(blocks.select(tr.doc, held.from, held.to)));
    }
    return true;
  };
}

function areSiblings(doc: PMNode, from: number, to: number): boolean {
  const $from = doc.resolve(from);
  return from < to && $from.nodeAfter?.isBlock === true && $from.sameParent(doc.resolve(to));
}

function itemDepthOf($pos: ResolvedPos, item: NodeType): number | null {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type === item) return depth;
  return null;
}

// Tab at the start of a list item nests it, elsewhere types a tab.
export const indent =
  (names: Names): Command =>
  (state, dispatch) => {
    if (state.selection instanceof NodeSelection)
      return tabOnSelectedNode(names, false)(state, dispatch);
    const item = itemType(names, state);
    if (item && state.selection.$from.parentOffset === 0 && sinkListItem(item)(state, dispatch)) {
      return true;
    }
    if (inTable(state)) return false;
    dispatch?.(state.tr.insertText(TAB));
    return true;
  };

// Shift-Tab lifts the item, or removes the tab before the caret; with nothing to outdent it is
// left to the platform.
export const outdent =
  (names: Names): Command =>
  (state, dispatch) => {
    if (state.selection instanceof NodeSelection)
      return tabOnSelectedNode(names, true)(state, dispatch);
    const { $from } = state.selection;
    const item = itemType(names, state);
    if (item && $from.parentOffset === 0 && liftListItem(item)(state, dispatch)) return true;
    if (inTable(state)) return false;
    const pos = $from.pos;
    if (pos > 0 && state.doc.textBetween(pos - 1, pos) === TAB) {
      dispatch?.(state.tr.delete(pos - 1, pos));
      return true;
    }
    return false;
  };

// The blocks a block command acts on; a list item's first line stands for the whole item.
export function blockRangeOf(
  names: Names,
  state: EditorState,
  blocks?: SelectedBlocks,
): { from: number; to: number } | null {
  const selected = blocks?.range(state);
  if (selected) return selected;
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    return { from: selection.from, to: selection.to };
  }
  const range = selection.$from.blockRange(selection.$to);
  if (!range) return null;
  if (range.depth > 0 && names.isItem(range.parent) && range.startIndex === 0) {
    return { from: range.$from.before(range.depth), to: range.$to.after(range.depth) };
  }
  return { from: range.start, to: range.end };
}

// The selection after its blocks moved by `shift`, of the kind it was.
function reselect(
  state: EditorState,
  doc: PMNode,
  range: { from: number; to: number },
  shift: number,
  blocks?: SelectedBlocks,
): Selection {
  if (blocks?.range(state)) return blocks.select(doc, range.from + shift, range.to + shift);
  return shifted(state.selection, doc, shift);
}

function shifted(selection: Selection, doc: PMNode, shift: number): Selection {
  if (selection instanceof NodeSelection) return NodeSelection.create(doc, selection.from + shift);
  return TextSelection.between(
    doc.resolve(selection.anchor + shift),
    doc.resolve(selection.head + shift),
  );
}

export function duplicateBlock(names: Names, blocks?: SelectedBlocks): Command {
  return (state, dispatch) => {
    const range = blockRangeOf(names, state, blocks);
    if (!range) return false;
    const $end = state.doc.resolve(range.to);
    const { content } = state.doc.slice(range.from, range.to);
    if (!cellAllows($end.parent, $end.index(), $end.index(), content)) return false;
    if (dispatch) {
      const tr = state.tr.insert(range.to, copiesOf(content));
      dispatch(tr.setSelection(reselect(state, tr.doc, range, range.to - range.from, blocks)));
    }
    return true;
  };
}

export function moveBlock(
  names: Names,
  direction: "up" | "down",
  blocks?: SelectedBlocks,
): Command {
  return (state, dispatch) => {
    const range = blockRangeOf(names, state, blocks);
    if (!range) return false;
    const $from = state.doc.resolve(range.from);
    const parent = $from.parent;
    const startIndex = $from.index();
    const endIndex = state.doc.resolve(range.to).index($from.depth);
    const moved = state.doc.slice(range.from, range.to).content;
    const neighbour =
      direction === "up"
        ? startIndex > 0
          ? parent.child(startIndex - 1)
          : null
        : endIndex < parent.childCount
          ? parent.child(endIndex)
          : null;
    // At the edge nothing moves, but the key is still taken. Nor where the parent cannot have them in that
    // order, as an item begins with its line.
    if (!neighbour || !dispatch) return true;
    const order = direction === "up" ? moved.addToEnd(neighbour) : moved.addToStart(neighbour);
    const [first, last] =
      direction === "up" ? [startIndex - 1, endIndex] : [startIndex, endIndex + 1];
    if (!parent.canReplace(first, last, order)) return true;
    const tr = state.tr;
    if (direction === "up") {
      tr.replaceWith(range.from - neighbour.nodeSize, range.to, order);
    } else {
      tr.replaceWith(range.from, range.to + neighbour.nodeSize, order);
    }
    const shift = direction === "up" ? -neighbour.nodeSize : neighbour.nodeSize;
    dispatch(tr.setSelection(reselect(state, tr.doc, range, shift, blocks)));
    return true;
  };
}

// Asks the host to follow an inline node (`openLink`): the selected one, or one beside the caret.
export function openNode(type: NodeType, where: "selected" | "beside"): Command {
  return (state, dispatch) => {
    const { selection } = state;
    const { $from } = selection;
    let link: PMNode | null | undefined;
    if (where === "selected") link = selection instanceof NodeSelection ? selection.node : null;
    else if (selection.empty)
      link = [$from.nodeAfter, $from.nodeBefore].find((node) => node?.type === type);
    if (link?.type !== type) return false;
    dispatch?.(request(state.tr, { type: "openLink", node: type.name, attrs: link.attrs }));
    return true;
  };
}

// Turns an attribute of the nearest node of the type around the selection from true to false.
export function flipAround(type: NodeType, attribute: string): Command {
  return (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.type !== type) continue;
      const attrs = { ...node.attrs, [attribute]: !node.attrs[attribute] };
      dispatch?.(state.tr.setNodeMarkup($from.before(depth), undefined, attrs));
      return true;
    }
    return false;
  };
}

// Folds or opens the nearest container around the selection that folds.
export const toggleFoldAround =
  (names: Names): Command =>
  (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (!names.isFoldable(node)) continue;
      const attrs = names.folded(node, names.isClosed(node));
      dispatch?.(state.tr.setNodeMarkup($from.before(depth), undefined, attrs));
      return true;
    }
    return false;
  };

// Mod-k: the host's link editor for the selection, or for the link around the caret, which
// becomes the selection. With neither, the key is left to the host (a command palette).
export const editLink =
  (link: MarkType | undefined): Command =>
  (state, dispatch) => {
    const { selection } = state;
    if (!selection.empty) {
      let href: unknown = null;
      if (link) {
        state.doc.nodesBetween(selection.from, selection.to, (node) => {
          href ??= link.isInSet(node.marks)?.attrs.href ?? null;
        });
      }
      dispatch?.(request(state.tr, { type: "host", name: "editLink", payload: { href } }));
      return true;
    }
    const { $from } = selection;
    const mark = link?.isInSet(state.storedMarks ?? $from.marks());
    const range = link && mark ? markRange($from, link) : null;
    if (!mark || !range) return false;
    const tr = state.tr.setSelection(TextSelection.create(state.doc, range.from, range.to));
    dispatch?.(request(tr, { type: "host", name: "editLink", payload: { href: mark.attrs.href } }));
    return true;
  };

// TipTap's getMarkRange: the text around `$pos` that carries the mark.
function markRange($pos: ResolvedPos, type: MarkType): { from: number; to: number } | null {
  const { parent } = $pos;
  let start = parent.childAfter($pos.parentOffset);
  if (!start.node || !type.isInSet(start.node.marks)) start = parent.childBefore($pos.parentOffset);
  if (!start.node) return null;
  const mark = type.isInSet(start.node.marks);
  if (!mark) return null;
  let first = start.index;
  let from = $pos.start() + start.offset;
  let last = first + 1;
  let to = from + start.node.nodeSize;
  while (first > 0 && mark.isInSet(parent.child(first - 1).marks)) {
    first--;
    from -= parent.child(first).nodeSize;
  }
  while (last < parent.childCount && mark.isInSet(parent.child(last).marks)) {
    to += parent.child(last).nodeSize;
    last++;
  }
  return { from, to };
}

export const toggleAllFolds =
  (names: Names): Command =>
  (state, dispatch) => {
    const folds: { pos: number; node: PMNode }[] = [];
    state.doc.descendants((node, pos) => {
      if (names.isFoldable(node)) folds.push({ pos, node });
    });
    if (folds.length === 0) return false;
    const open = !folds.some(({ node }) => !names.isClosed(node));
    if (dispatch) {
      const tr = state.tr;
      for (const { pos, node } of folds) {
        tr.setNodeMarkup(pos, undefined, names.folded(node, open));
      }
      dispatch(tr);
    }
    return true;
  };

// `range`: blocks other than the selection's (a menu opened on a block).
export function turnIntoCommand(
  names: Names,
  type: TurnIntoType,
  range?: { from: number; to: number } | null,
): Command {
  return (state, dispatch) => {
    const target = range ?? turnIntoTargets(names, state);
    if (!target) return false;
    const tr = state.tr;
    if (!turnInto(names, tr, target, type)) return false;
    dispatch?.(tr);
    return true;
  };
}

// The block made a toggle, or the toggle or other folding container around it undone.
export const toggleToggle =
  (names: Names): Command =>
  (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (!names.isFoldable(node)) continue;
      if (!names.isToggle(node)) return lift(state, dispatch);
      const pos = $from.before(depth);
      dispatch?.(state.tr.replaceWith(pos, pos + node.nodeSize, node.content));
      return true;
    }
    return turnIntoCommand(names, "toggle")(state, dispatch);
  };

// Notion's "Text": out of every list, as a paragraph.
export const turnIntoText =
  (names: Names): Command =>
  (state, dispatch) => {
    const tr = state.tr;
    const taskItem = names.type(state.schema, "taskItem");
    const listItem = names.type(state.schema, "listItem");
    const paragraph = names.type(state.schema, "paragraph");
    for (let depth = state.selection.$from.depth; depth > 0; depth--) {
      const lifted =
        (taskItem && then(state, tr, liftListItem(taskItem))) ||
        (listItem && then(state, tr, liftListItem(listItem)));
      if (!lifted) break;
    }
    if (!paragraph) return false;
    const changed = then(state, tr, setBlockType(paragraph));
    if (!changed && !tr.docChanged) return false;
    dispatch?.(tr);
    return true;
  };

// First press: the block's text. A second press (or an empty block) is left to select all.
export const selectBlockText: Command = (state, dispatch) => {
  const { selection } = state;
  const { $from, $to } = selection;
  if (selection instanceof NodeSelection) return false;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return false;
  const start = $from.start();
  const end = $from.end();
  if (start === end || (selection.from === start && selection.to === end)) return false;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
  return true;
};
