// Notion's toggles on Lydie's schema: a callout of kind "toggle" whose first block is its line
// (`> [!toggle]-`). Ported from @lydie/editor's toggle.ts, callout-edges.ts and toggle-indent.ts.
import { Fragment, NodeRange } from "prosemirror-model";
import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import { liftTarget } from "prosemirror-transform";

export const TOGGLE_KIND = "toggle";

export const isCallout = (node: PMNode | null | undefined) => node?.type.name === "callout";

export const isToggle = (node: PMNode | null | undefined) =>
  isCallout(node) && node!.attrs.kind === TOGGLE_KIND;

// Lydie's Markdown keeps a fold as "+" or "-", its web editor as "open" or "closed"; a document
// may hold either, so both are read and a change keeps the form the node already has.
export const isFoldable = (node: PMNode) =>
  isCallout(node) && node.attrs.fold !== null && node.attrs.fold !== undefined;

export const isClosed = (node: PMNode) =>
  isCallout(node) && (node.attrs.fold === "closed" || node.attrs.fold === "-");

export function foldValue(open: boolean, like?: unknown): string {
  if (like === "open" || like === "closed") return open ? "open" : "closed";
  return open ? "+" : "-";
}

// The form a schema keeps a fold in: Markdown's ("+", "-") or the web editor's ("open",
// "closed"). Folds the preset creates are written in it.
export type FoldForm = "markdown" | "editor";

export function newFold(form: FoldForm | undefined, open: boolean): string {
  return foldValue(open, form === "editor" ? "open" : null);
}

export function command(make: (state: EditorState) => Transaction | null): Command {
  return (state, dispatch) => {
    const tr = make(state);
    if (!tr) return false;
    dispatch?.(tr);
    return true;
  };
}

// The toggle whose line holds the caret.
function toggleOfLine($pos: ResolvedPos): { node: PMNode; pos: number } | null {
  if (!$pos.parent.isTextblock || $pos.depth < 2) return null;
  const depth = $pos.depth - 1;
  const node = $pos.node(depth);
  if (!isToggle(node) || $pos.index(depth) !== 0) return null;
  return { node, pos: $pos.before(depth) };
}

// What Enter leaves beside a toggle: another toggle, or a paragraph beside a toggle heading.
function sibling(schema: Schema, toggle: PMNode, content: Fragment): PMNode {
  const line = toggle.firstChild!;
  const paragraph = schema.nodes.paragraph!.create(null, content);
  if (line.type.name === "heading") return paragraph;
  return schema.nodes.callout!.create(
    { kind: TOGGLE_KIND, title: null, fold: foldValue(false, toggle.attrs.fold) },
    [paragraph],
  );
}

// Enter in a toggle's line: an empty toggle becomes text; at the start of the line the toggle
// moves down below an empty one; a closed toggle starts the next toggle with the text after the
// caret, an open one goes on inside (the default split).
export function toggleEnter(state: EditorState): Transaction | null {
  const { selection, schema } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.spec.code) return null;
  const toggle = toggleOfLine($from);
  if (!toggle) return null;
  const line = $from.parent;
  if (line.content.size === 0 && toggle.node.childCount === 1) {
    const tr = state.tr.replaceWith(
      toggle.pos,
      toggle.pos + toggle.node.nodeSize,
      schema.nodes.paragraph!.create(),
    );
    return tr.setSelection(TextSelection.create(tr.doc, toggle.pos + 1));
  }
  if (line.content.size > 0 && $from.parentOffset === 0) {
    const empty = sibling(schema, toggle.node, Fragment.empty);
    const $toggle = state.doc.resolve(toggle.pos);
    const index = $toggle.index();
    if (!$toggle.parent.canReplaceWith(index, index, empty.type)) return null;
    const tr = state.tr.insert(toggle.pos, empty);
    return tr.setSelection(TextSelection.create(tr.doc, $from.pos + empty.nodeSize));
  }
  if (!isClosed(toggle.node)) return null;
  const next = sibling(schema, toggle.node, line.content.cut($from.parentOffset));
  const tr = state.tr.delete($from.pos, $from.end());
  const at = tr.mapping.map(toggle.pos + toggle.node.nodeSize);
  tr.insert(at, next);
  const caret = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, caret.$from.start()));
  return tr;
}

// Backspace at the start of a toggle's line: no longer a toggle, its blocks stay where they are.
export function toggleBackspace(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!selection.empty || selection.$from.parentOffset !== 0) return null;
  const toggle = toggleOfLine(selection.$from);
  if (!toggle) return null;
  const tr = state.tr.replaceWith(
    toggle.pos,
    toggle.pos + toggle.node.nodeSize,
    toggle.node.content,
  );
  return tr.setSelection(TextSelection.create(tr.doc, toggle.pos + 1));
}

// Code and math keep their own text: they are never joined with a line.
const LINES = new Set(["paragraph", "heading"]);

function canJoinLines(line: PMNode, next: PMNode) {
  return (
    LINES.has(line.type.name) &&
    LINES.has(next.type.name) &&
    line.canReplace(line.childCount, line.childCount, next.content)
  );
}

// The end of what `node` (at `pos`) shows: its last textblock, a closed toggle's line, or the node
// itself when that is all there is to see.
function visibleEnd(doc: PMNode, node: PMNode, pos: number): Selection {
  if (node.isTextblock) return TextSelection.create(doc, pos + node.nodeSize - 1);
  if (isClosed(node)) {
    const line = node.firstChild;
    return isToggle(node) && line?.isTextblock
      ? TextSelection.create(doc, pos + line.nodeSize)
      : NodeSelection.create(doc, pos);
  }
  const last = node.lastChild;
  if (node.isAtom || !last) return NodeSelection.create(doc, pos);
  if (node.type.spec.tableRole === "table" || node.type.name === "table") {
    return (
      Selection.findFrom(doc.resolve(pos + node.nodeSize - 1), -1, true) ??
      NodeSelection.create(doc, pos)
    );
  }
  return visibleEnd(doc, last, pos + node.nodeSize - 1 - last.nodeSize);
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

// Backspace at the start of a block right after a callout: text joins the line shown above it,
// never two callouts into one.
export function backspaceAfterCallout(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== 0) return null;
  const $cut = cutBefore($from);
  const before = $cut?.nodeBefore;
  if (!$cut || !before || !isCallout(before)) return null;
  const { tr } = state;

  if ($cut.depth < $from.depth - 1) {
    const container = $from.node($cut.depth + 1);
    if (!isCallout(container) && container.type.name !== "blockquote") return null;
    return liftFirstBlock(tr, $cut.pos);
  }

  const block = $from.parent;
  const start = $from.before();
  const end = visibleEnd(state.doc, before, $cut.pos - before.nodeSize);
  const line = end instanceof TextSelection ? end.$from.parent : null;
  if (line && canJoinLines(line, block)) {
    tr.delete(start, start + block.nodeSize).insert(end.from, block.content);
    return tr.setSelection(TextSelection.create(tr.doc, end.from));
  }
  if (block.content.size === 0) tr.delete(start, start + block.nodeSize);
  return tr.setSelection(end.map(tr.doc, tr.mapping));
}

// Delete at the end of a callout's last line (or a closed toggle's line), or before a toggle.
export function deleteAtCalloutEdge(state: EditorState): Transaction | null {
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
      if (isToggle(parent) && isClosed(parent) && index === 0) hidden = true;
      else {
        $cut = $from.doc.resolve($from.after(depth + 1));
        break;
      }
    }
    if (parent.type.spec.isolating) break;
  }

  const after = $cut?.nodeAfter;
  if (!$cut || !after) return hidden ? state.tr : null;
  if (!hidden && !isCallout($cut.nodeBefore)) {
    // ProseMirror would lift a toggle's line out and make the next block its line.
    if (!isToggle(after) || $from.parent.content.size === 0) return null;
  }
  const { tr } = state;

  if (isToggle(after)) return tr.replaceWith($cut.pos, $cut.pos + after.nodeSize, after.content);
  if (after.isTextblock) {
    const block = $from.parent;
    if (canJoinLines(block, after) || after.content.size === 0) {
      tr.delete($cut.pos, $cut.pos + after.nodeSize).insert($from.pos, after.content);
      return tr.setSelection(TextSelection.create(tr.doc, $from.pos));
    }
  }
  if (isCallout(after) || after.type.name === "blockquote") {
    const lifted = liftFirstBlock(tr, $cut.pos);
    if (lifted) return lifted;
  }
  return tr.setSelection(NodeSelection.create(tr.doc, $cut.pos));
}

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
// Blocks whose first child is their line: a caret on that line stands for the whole block.
const lineOwner = (node: PMNode) =>
  isToggle(node) || ["listItem", "taskItem", "blockquote"].includes(node.type.name);

// The sibling blocks the selection stands for, or null where Tab keeps another meaning.
function selectedBlocks(state: EditorState): NodeRange | null {
  const { selection } = state;
  const { $from, $to } = selection;
  if (selection instanceof NodeSelection) {
    if (selection.node.isInline) return null;
  } else if (selection instanceof TextSelection) {
    if ($from.parent === $to.parent && !LINES.has($from.parent.type.name)) return null;
  } else {
    return null;
  }
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.spec.tableRole || node.type.name.startsWith("table")) return null;
  }
  let range = $from.blockRange($to);
  while (range && range.startIndex === 0 && range.depth > 0 && lineOwner(range.parent)) {
    range = new NodeRange(range.$from, range.$to, range.depth - 1);
  }
  if (!range || range.parent.type.name === "columnList") return null;
  for (let index = range.startIndex; index < range.endIndex; index++) {
    if (range.parent.child(index).type.name === "columnList") return null;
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
export function indentIntoToggle(state: EditorState): Transaction | null {
  const range = selectedBlocks(state);
  if (!range) return null;
  const { parent, start, end, startIndex, endIndex, depth, $from } = range;
  const tr = state.tr;
  let toggle: PMNode;
  let togglePos: number;
  let shift: number;
  const moved = state.doc.slice(start, end).content;
  if (LISTS.has(parent.type.name)) {
    // A later item nests under the item above it; the first goes into a toggle before its list.
    if (startIndex > 0 || depth === 0) return null;
    const index = $from.index(depth - 1);
    const prev = index > 0 ? $from.node(depth - 1).child(index - 1) : null;
    if (!prev || !isToggle(prev)) return null;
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
    if (!prev || !isToggle(prev)) return null;
    toggle = prev;
    togglePos = start - prev.nodeSize;
    tr.delete(start, end);
    tr.insert(start - 1, moved);
    shift = -1;
  }
  if (isClosed(toggle)) {
    tr.setNodeMarkup(togglePos, undefined, {
      ...toggle.attrs,
      fold: foldValue(true, toggle.attrs.fold),
    });
  }
  return shifted(state, tr, shift);
}

// Shift-Tab on blocks under a toggle's line moves them to just after the toggle.
export function outdentFromToggle(state: EditorState): Transaction | null {
  const range = selectedBlocks(state);
  if (!range || !isToggle(range.parent) || range.startIndex === 0) return null;
  const { parent, start, end, depth, $from } = range;
  const after = $from.before(depth) + parent.nodeSize;
  const tr = state.tr.insert(after, state.doc.slice(start, end).content).delete(start, end);
  return shifted(state, tr, after - end);
}
