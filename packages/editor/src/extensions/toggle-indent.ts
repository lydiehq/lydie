// Tab and Shift-Tab around toggles, as Notion: Tab on blocks right after a toggle moves them into
// it, at the end, and opens it; Shift-Tab on blocks under a toggle's line moves them out, to just
// after the toggle. List items that can nest under the item above, code, tables and rows of
// columns are left to the indent handler.
import { NodeRange } from "@tiptap/pm/model";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";

import type { CalloutAttrs } from "./callout";
import { isToggle } from "./turn-into";

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
// Blocks whose first child is their line: a caret on that line stands for the whole block.
const lineOwner = (node: ProseMirrorNode) =>
  isToggle(node) || ["listItem", "taskItem", "blockquote"].includes(node.type.name);

// The sibling blocks the selection stands for, or null where Tab keeps another meaning.
function selectedBlocks(state: EditorState): NodeRange | null {
  const { selection } = state;
  const { $from, $to } = selection;
  if (selection instanceof NodeSelection) {
    if (selection.node.isInline) return null;
  } else if (selection instanceof TextSelection) {
    // Inside code or math Tab is text.
    if ($from.parent === $to.parent && !["paragraph", "heading"].includes($from.parent.type.name)) {
      return null;
    }
  } else {
    return null;
  }
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.spec.tableRole) return null;
  }
  let range = $from.blockRange($to);
  while (range && range.startIndex === 0 && range.depth > 0 && lineOwner(range.parent)) {
    range = new NodeRange(range.$from, range.$to, range.depth - 1);
  }
  if (!range || range.parent.type.name === "columnList") return null;
  for (let index = range.startIndex; index < range.endIndex; index++) {
    // A row of columns lives at the top level only.
    if (range.parent.child(index).type.name === "columnList") return null;
  }
  return range;
}

// The same selection, `shift` further on: the moved blocks keep their content.
function shifted(state: EditorState, tr: Transaction, shift: number) {
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    return tr.setSelection(NodeSelection.create(tr.doc, selection.from + shift));
  }
  return tr.setSelection(
    TextSelection.create(tr.doc, selection.anchor + shift, selection.head + shift),
  );
}

export function indentIntoToggle(state: EditorState): Transaction | null {
  const range = selectedBlocks(state);
  if (!range) return null;
  const { parent, start, end, startIndex, endIndex, depth, $from } = range;
  const tr = state.tr;
  let toggle: ProseMirrorNode;
  let togglePos: number;
  let shift: number;
  const moved = state.doc.slice(start, end).content;
  if (LISTS.has(parent.type.name)) {
    // A later item nests under the item above it (the indent handler); the first one goes into a
    // toggle before its list, in a list of the same kind.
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
      // Joins the list the toggle ends with.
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
  if ((toggle.attrs as CalloutAttrs).fold === "closed") {
    tr.setNodeMarkup(togglePos, undefined, { ...toggle.attrs, fold: "open" });
  }
  return shifted(state, tr, shift).scrollIntoView();
}

export function outdentFromToggle(state: EditorState): Transaction | null {
  const range = selectedBlocks(state);
  if (!range || !isToggle(range.parent) || range.startIndex === 0) return null;
  const { parent, start, end, depth, $from } = range;
  const after = $from.before(depth) + parent.nodeSize;
  const tr = state.tr.insert(after, state.doc.slice(start, end).content).delete(start, end);
  return shifted(state, tr, after - end).scrollIntoView();
}
