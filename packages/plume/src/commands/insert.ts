// Commands that set, toggle and insert, for whatever nodes and marks a definition names.
import { lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { Attrs, MarkType, Node as PMNode, NodeType } from "prosemirror-model";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState } from "prosemirror-state";

import { orAfterClearing } from "../clear-nodes";
import { takesBlock } from "../grid";
import { setMark } from "../mark-steps";
import type { Names } from "../names";
import {
  blockTypeApplies,
  caretAfterBlock,
  caretInLineAt,
  checkedLocally,
  markApplies,
  sameAttrs,
  someBetween,
} from "./basics";
import { parseReference } from "./references";

type Args = Record<string, unknown>;

export const argsOf = (args: unknown): Args =>
  typeof args === "object" && args !== null ? (args as Args) : {};

// TipTap's toggle: a selection only partly marked gets the mark all over, spaces included.
export const switchMark = (type: MarkType): Command => {
  const atCaret = toggleMark(type, null, { removeWhenPresent: false, includeWhitespace: true });
  const onRange: Command = (state, dispatch) => {
    if (!markApplies(state, type)) return false;
    const { doc, selection, tr } = state;
    const isMissing = selection.ranges.some(({ $from, $to }) =>
      someBetween(doc, $from.pos, $to.pos, (node, pos, parent) => {
        if (type.isInSet(node.marks) || !parent.type.allowsMarkType(type)) return false;
        // A formula takes none, so it would be missing one for ever.
        if (node.isInline && !node.isAtom) return false;
        const [start, end] = [$from.pos - pos, $to.pos - pos];
        const text = node.isText ? node.text!.slice(Math.max(0, start), end) : null;
        return text === null || text.trim() !== "";
      }),
    );
    // Selected cells come with the head's first.
    const ranges = selection.ranges.map(({ $from, $to }) => ({ from: $from.pos, to: $to.pos }));
    setMark(
      tr,
      ranges.sort((a, b) => a.from - b.from),
      type,
      isMissing,
    );
    dispatch!(tr.scrollIntoView());
    return true;
  };
  return checkedLocally(
    (state, dispatch, view) => (state.selection.empty ? atCaret : onRange)(state, dispatch, view),
    (state) => markApplies(state, type),
  );
};

export const setBlock = (type: NodeType, attrs?: Attrs): Command =>
  checkedLocally(setBlockType(type, attrs), (state) => blockTypeApplies(state, type, attrs));

// TipTap's setNode: the block's own attributes, then those given; out of its wrappers first
// where the type cannot be set inside them (a heading in a list item).
export const setBlockClearing =
  (type: NodeType, attrs?: Attrs): Command =>
  (state, dispatch) => {
    const { $anchor, $head } = state.selection;
    const own = $anchor.sameParent($head) ? $anchor.parent.attrs : {};
    return orAfterClearing(setBlock(type, { ...own, ...attrs }))(state, dispatch);
  };

export const toggleBlock =
  (names: Names, type: NodeType, attrs?: Attrs): Command =>
  (state, dispatch) => {
    const { parent } = state.selection.$from;
    const active = parent.type === type && (!attrs || sameAttrs(parent.attrs, attrs));
    if (!active) return setBlock(type, attrs)(state, dispatch);
    const paragraph = names.type(state.schema, "paragraph");
    return paragraph ? setBlock(paragraph)(state, dispatch) : false;
  };

export const toggleList =
  (names: Names, list: NodeType, item: NodeType): Command =>
  (state, dispatch) => {
    const { selection } = state;
    const { $from } = selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (!names.isList(node)) continue;
      if (node.type === list) return liftListItem(item)(state, dispatch);
      if (!dispatch) return true;
      const children: PMNode[] = [];
      node.forEach((child) => children.push(item.create(null, child.content)));
      const pos = $from.before(depth);
      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, list.create(null, children));
      // The new list has the same shape, so every position inside it still holds.
      dispatch(tr.setSelection(Selection.fromJSON(tr.doc, selection.toJSON())));
      return true;
    }
    return orAfterClearing(wrapInList(list))(state, dispatch);
  };

export const toggleWrap =
  (type: NodeType): Command =>
  (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type === type) return lift(state, dispatch);
    }
    return wrapIn(type)(state, dispatch);
  };

// Whether the selection is in a node of the type with these attributes.
function within(state: EditorState, type: NodeType, attrs: Attrs = {}) {
  const { $from, $to } = state.selection;
  for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type === type && sameAttrs(node.attrs, attrs)) return true;
  }
  return false;
}

// TipTap's toggleWrap: out of a container with the given attributes, else into a new one.
export const toggleWrapWith =
  (type: NodeType, attrs?: Attrs): Command =>
  (state, dispatch) =>
    (within(state, type, attrs) ? lift : wrapIn(type, attrs))(state, dispatch);

export const liftFrom =
  (type: NodeType): Command =>
  (state, dispatch) =>
    within(state, type) && lift(state, dispatch);

export const lineBreak =
  (names: Names): Command =>
  (state, dispatch) => {
    const type = names.type(state.schema, "lineBreak");
    if (!type || state.selection.$from.parent.type.spec.code) return false;
    dispatch?.(state.tr.replaceSelectionWith(type.create()));
    return true;
  };

export const insertNode =
  (node: PMNode): Command =>
  (state, dispatch) => {
    if (!takesBlock(state.selection.$from, node.type)) return false;
    dispatch?.(state.tr.replaceSelectionWith(node));
    return true;
  };

// A link to a page or an embed of one, from the text between its brackets or its attributes.
export function insertReference(type: NodeType, whole: boolean, args: unknown): Command {
  const attrs = typeof args === "string" ? { target: args } : argsOf(args);
  const { target } = attrs;
  if (typeof target !== "string") return () => false;
  // `target` alone may be the whole text between the brackets.
  const alone =
    attrs.heading === undefined && attrs.blockId === undefined && attrs.alias === undefined;
  const parse = typeof args === "string" || (whole && alone);
  const node = type.create(parse ? parseReference(target) : attrs);
  if (type.isInline) return insertNode(node);
  // Left selected, it would be what the next one replaces.
  return (state, dispatch) => {
    if (!takesBlock(state.selection.$from, type)) return false;
    if (!dispatch) return true;
    const tr = state.tr.replaceSelectionWith(node);
    let end = tr.doc.content.size;
    tr.steps
      .at(-1)
      ?.getMap()
      .forEach((_from, _to, _newFrom, newTo) => (end = newTo));
    dispatch(caretInLineAt(tr, end));
    return true;
  };
}

// The caret goes into the block after the one put in, or a new line made there.
export const insertBlock =
  (type: NodeType): Command =>
  (state, dispatch) => {
    const { selection } = state;
    if (!takesBlock(selection.$from, type)) return false;
    if (!dispatch) return true;
    const tr =
      selection instanceof NodeSelection
        ? state.tr.insert(selection.$to.pos, type.create())
        : state.tr.replaceSelectionWith(type.create());
    dispatch(caretAfterBlock(tr));
    return true;
  };

// TipTap's insertTable: a header row when asked, and the caret in the first cell.
export function insertTable(names: Names, args: unknown): Command {
  const given = argsOf(args);
  const count = (value: unknown) =>
    Number.isInteger(value) && (value as number) > 0 ? (value as number) : 3;
  const rows = count(given.rows);
  const columns = count(given.columns ?? given.cols);
  const header = (given.header ?? given.withHeaderRow) !== false;
  return (state, dispatch) => {
    const { schema } = state;
    const table = names.type(schema, "table");
    const row = names.type(schema, "tableRow");
    const cell = names.type(schema, "tableCell");
    const head = names.type(schema, "tableHeader");
    if (!table || !row || !cell || !takesBlock(state.selection.$from, table)) return false;
    if (!dispatch) return true;
    const line = (type: NodeType) =>
      row.createChecked(
        null,
        Array.from({ length: columns }, () => type.createAndFill()!),
      );
    const lines = Array.from({ length: rows }, (_, index) =>
      line(header && index === 0 && head ? head : cell),
    );
    const made = table.createChecked(null, lines);
    const tr = state.tr.replaceSelectionWith(made);
    // In the place of selected cells the others are emptied too, and those before it move it.
    let offset = Math.min(state.selection.from, tr.doc.content.size);
    tr.doc.descendants((node, pos) => {
      if (node === made) offset = pos + 1;
    });
    dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(offset))));
    return true;
  };
}

// Two to `max` columns after the top-level block, or in place of an empty line.
export const insertColumns =
  (names: Names, count: unknown, max: number): Command =>
  (state, dispatch) => {
    const paragraph = names.type(state.schema, "paragraph");
    const column = names.type(state.schema, "column");
    const list = names.type(state.schema, "columnList");
    if (!column || !list || !paragraph) return false;
    const total = Math.min(Math.max(Math.round(typeof count === "number" ? count : 2), 2), max);
    const row = list.create(
      null,
      Array.from({ length: total }, () => column.create(null, paragraph.create())),
    );
    const { selection } = state;
    const { $from } = selection;
    const from = $from.depth === 0 ? selection.from : $from.before(1);
    const block = state.doc.nodeAt(from);
    if (!block) return false;
    if (!dispatch) return true;
    const empty = block.type === paragraph && block.content.size === 0;
    const at = empty ? from : from + block.nodeSize;
    const tr = state.tr;
    if (empty) tr.replaceWith(from, from + block.nodeSize, row);
    else tr.insert(at, row);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 3)).scrollIntoView());
    return true;
  };

// The link on the selection, or none.
export const setLink =
  (link: MarkType, href: unknown): Command =>
  (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    const tr = state.tr.removeMark(from, to, link);
    if (typeof href === "string" && href) tr.addMark(from, to, link.create({ href }));
    else if (!state.doc.rangeHasMark(from, to, link)) return false;
    dispatch?.(tr);
    return true;
  };
