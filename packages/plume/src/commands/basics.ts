import { splitBlock } from "prosemirror-commands";
import type { Attrs, MarkType, Node as PMNode, NodeType } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";

// TipTap's keepMarks on Return: the new line types with the marks the caret had, but a link's
// (its `keepOnSplit: false`), which the web's schema makes inclusive and Markdown's does not.
export function keepingMarks(command: Command, link: string | undefined): Command {
  return (state, dispatch, view) => {
    const { storedMarks, selection } = state;
    const marks = storedMarks ?? (selection.$to.parentOffset ? selection.$from.marks() : null);
    if (!marks || !dispatch) return command(state, dispatch, view);
    const kept = marks.filter(
      (mark) => mark.type.name !== link && mark.type.spec.inclusive !== false,
    );
    return command(state, (tr) => dispatch(tr.ensureMarks(kept)), view);
  };
}

// prosemirror-commands' splitBlock, but for a selection whose deletion leaves no line to split: the last items of
// a list, say, with a divider after it. A line then takes its place, or the nearest after it that can hold one.
export const splitBlockOrLine: Command = (state, dispatch, view) => {
  const { selection, schema } = state;
  if (selection.empty || selection instanceof NodeSelection)
    return splitBlock(state, dispatch, view);
  const tr = state.tr.deleteSelection();
  if (tr.selection.$from.parent.inlineContent) return splitBlock(state, dispatch, view);
  const line = schema.topNodeType.contentMatch.defaultType;
  const $at = tr.doc.resolve(tr.mapping.map(selection.from));
  for (let depth = $at.depth; line?.isTextblock && depth >= 0; depth--) {
    const index = depth === $at.depth ? $at.index() : $at.indexAfter(depth);
    if (!$at.node(depth).canReplaceWith(index, index, line)) continue;
    const pos = depth === $at.depth ? $at.pos : $at.after(depth + 1);
    tr.insert(pos, line.create());
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView());
    return true;
  }
  return false;
};

// prosemirror-schema-list's splitListItem, whose releases differ in which of the two items keeps the attributes: the
// one with the words, or with the first of them. The other gets its own, so a task's tick is never on a new line.
export const splitItem =
  (type: NodeType, attributes?: Attrs): Command =>
  (state, dispatch, view) => {
    const split = splitListItem(type, attributes ?? undefined);
    if (!attributes || !dispatch) return split(state, dispatch, view);
    const { $from } = state.selection;
    const old = $from.depth > 1 ? $from.node(-1) : null;
    return split(
      state,
      (tr) => {
        const { $from: $now } = tr.selection;
        const item = $now.depth > 1 && $now.node(-1).type === type ? $now.node(-1) : null;
        const $item = item && tr.doc.resolve($now.before(-1));
        const before = $item?.nodeBefore;
        // An empty item that left its list was not divided.
        if (!old || !item || !$item || before?.type !== type || !old.content.size)
          return dispatch(tr);
        if ($from.parent.content.size === 0 && $from.indexAfter(-1) === old.childCount)
          return dispatch(tr);
        const own = { ...old.attrs, ...attributes };
        const isAtStart =
          before.textContent === "" && before.childCount === 1 && item.textContent !== "";
        const [first, second] = isAtStart ? [own, old.attrs] : [old.attrs, own];
        if (!sameAttrs(before.attrs, first))
          tr.setNodeMarkup($item.pos - before.nodeSize, null, first, before.marks);
        if (!sameAttrs(item.attrs, second)) tr.setNodeMarkup($item.pos, null, second, item.marks);
        dispatch(tr);
      },
      view,
    );
  };

// TipTap's deleteCurrentNode, in its Delete: an empty block goes as a whole.
export const deleteCurrentNode: Command = (state, dispatch) => {
  const { $anchor } = state.selection;
  const current = $anchor.parent;
  if (current.content.size > 0) return false;
  for (let depth = $anchor.depth; depth > 0; depth--) {
    if ($anchor.node(depth).type !== current.type) continue;
    dispatch?.(state.tr.delete($anchor.before(depth), $anchor.after(depth)));
    return true;
  }
  return false;
};

export function sameAttrs(attrs: Record<string, unknown>, wanted: Record<string, unknown>) {
  for (const name in wanted) if (attrs[name] !== wanted[name]) return false;
  return true;
}

// ProseMirror's mark and block-type checks walk the document's top level from the start
// (`nodesBetween`), and resolve the position before the block afresh. `check` gives the same answer from
// the selection where that is inside one textblock, and else as soon as it is known. Running the command
// is ProseMirror's.
export function checkedLocally(command: Command, check: (state: EditorState) => boolean): Command {
  return (state, dispatch, view) => (dispatch ? command(state, dispatch, view) : check(state));
}

function inOneTextblock(state: EditorState) {
  const { $from, $to } = state.selection;
  return (
    state.selection.ranges.length === 1 &&
    $from.depth > 0 &&
    $from.parent.isTextblock &&
    $from.sameParent($to)
  );
}

// The caret after the block the last step put in, in the block that follows or in a new line.
export function caretAfterBlock(tr: Transaction): Transaction {
  // Right after what went in, as TipTap's insertContent leaves the selection.
  let end = tr.doc.content.size;
  tr.steps[tr.steps.length - 1]!.getMap().forEach((_from, _to, _newFrom, newTo) => (end = newTo));
  const { $to } = Selection.near(tr.doc.resolve(end), -1);
  const after = $to.nodeAfter;
  if ($to.parent.isTextblock) return tr.setSelection(TextSelection.create(tr.doc, $to.pos));
  if (after?.isTextblock) return tr.setSelection(TextSelection.create(tr.doc, $to.pos + 1));
  if (after) return tr.setSelection(NodeSelection.create(tr.doc, $to.pos));
  const line = $to.parent.type.contentMatch.defaultType?.create();
  if (!line) return tr;
  return tr.insert($to.pos, line).setSelection(TextSelection.create(tr.doc, $to.pos + 1));
}

// The caret in the line at `end`, made when what is there is no line of text: never on an object,
// which the next insertion would replace, nor in a list or a closed container.
export function caretInLineAt(tr: Transaction, end: number): Transaction {
  const $end = tr.doc.resolve(end);
  if ($end.parent.isTextblock) return tr.setSelection(TextSelection.create(tr.doc, end));
  const after = $end.nodeAfter;
  if (!after?.isTextblock || after.type.spec.code) {
    const line = $end.parent.type.contentMatch.defaultType;
    const index = $end.index();
    if (!line?.isTextblock || !$end.parent.canReplaceWith(index, index, line)) return tr;
    tr.insert(end, line.create());
  }
  return tr.setSelection(TextSelection.create(tr.doc, end + 1));
}

// Whether `test` holds for a node between two positions. `nodesBetween` goes on to the last node however
// soon the answer is there, and a toolbar asks for each of its buttons while a selection is dragged.
export function someBetween(
  parent: PMNode,
  from: number,
  to: number,
  test: (node: PMNode, pos: number, parent: PMNode) => boolean,
  start = 0,
): boolean {
  for (let index = 0, pos = start; index < parent.childCount && pos < to; index++) {
    const child = parent.child(index);
    const end = pos + child.nodeSize;
    if (end > from) {
      if (test(child, pos, parent)) return true;
      if (child.content.size && someBetween(child, from, to, test, pos + 1)) return true;
    }
    pos = end;
  }
  return false;
}

// prosemirror-commands' `markApplies`, as `toggleMark` calls it.
export function markApplies(state: EditorState, type: MarkType): boolean {
  const { selection, doc } = state;
  if (selection.empty && !(selection as TextSelection).$cursor) return false;
  const takes = (node: PMNode) => node.inlineContent && node.type.allowsMarkType(type);
  if (inOneTextblock(state)) {
    const { $from, $to } = selection;
    if (takes($from.parent)) return true;
    return someBetween($from.parent, $from.parentOffset, $to.parentOffset, takes);
  }
  return selection.ranges.some(
    ({ $from, $to }) =>
      ($from.depth === 0 && takes(doc)) || someBetween(doc, $from.pos, $to.pos, takes),
  );
}

// prosemirror-commands' `setBlockType` check.
export function blockTypeApplies(state: EditorState, type: NodeType, attrs?: Attrs): boolean {
  if (inOneTextblock(state)) {
    const { $from } = state.selection;
    const node = $from.parent;
    if (node.hasMarkup(type, attrs)) return false;
    if (node.type === type) return true;
    const index = $from.index($from.depth - 1);
    return $from.node($from.depth - 1).canReplaceWith(index, index + 1, type);
  }
  const { doc, selection } = state;
  return selection.ranges.some(({ $from, $to }) =>
    someBetween(doc, $from.pos, $to.pos, (node, pos) => {
      if (!node.isTextblock || node.hasMarkup(type, attrs)) return false;
      if (node.type === type) return true;
      const $pos = doc.resolve(pos);
      const index = $pos.index();
      return $pos.parent.canReplaceWith(index, index + 1, type);
    }),
  );
}
