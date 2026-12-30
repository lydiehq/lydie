// Backspace and Delete across a callout's edge (a toggle is a callout). ProseMirror's joinBackward
// and joinForward move the block beyond the edge into the callout and then join it with a callout
// right after (their rule for lists), merging two toggles, and reach into a closed toggle's hidden
// blocks. Text joins the line shown beside it instead, as in TipTap's blockquote and Notion.
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { liftTarget } from "@tiptap/pm/transform";

import type { CalloutAttrs } from "./callout";
import { isToggle } from "./turn-into";

const isCallout = (node: ProseMirrorNode | null | undefined) => node?.type.name === "callout";

const isClosed = (node: ProseMirrorNode) =>
  isCallout(node) && (node.attrs as CalloutAttrs).fold === "closed";

// Code and math keep their own text: they are never joined with a line.
const LINES = new Set(["paragraph", "heading"]);

function canJoinLines(line: ProseMirrorNode, next: ProseMirrorNode) {
  return (
    LINES.has(line.type.name) &&
    LINES.has(next.type.name) &&
    line.canReplace(line.childCount, line.childCount, next.content)
  );
}

// The end of what `node` (at `pos`) shows: its last textblock, a closed toggle's line, the node
// itself when that is all there is to see (a closed callout, an image).
function visibleEnd(doc: ProseMirrorNode, node: ProseMirrorNode, pos: number): Selection {
  if (node.isTextblock) return TextSelection.create(doc, pos + node.nodeSize - 1);
  if (isClosed(node)) {
    const line = node.firstChild;
    return isToggle(node) && line?.isTextblock
      ? TextSelection.create(doc, pos + line.nodeSize)
      : NodeSelection.create(doc, pos);
  }
  const last = node.lastChild;
  if (node.isAtom || !last) return NodeSelection.create(doc, pos);
  if (node.type.spec.tableRole === "table") {
    return (
      Selection.findFrom(doc.resolve(pos + node.nodeSize - 1), -1, true) ??
      NodeSelection.create(doc, pos)
    );
  }
  return visibleEnd(doc, last, pos + node.nodeSize - 1 - last.nodeSize);
}

// ProseMirror's findCutBefore: the gap before the outermost block that `$pos` starts.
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

// Backspace at the start of a block right after a callout.
export function backspaceAfterCallout(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== 0) return null;
  const $cut = cutBefore($from);
  const before = $cut?.nodeBefore;
  if (!$cut || !before || !isCallout(before)) return null;
  const { tr } = state;

  // The first block of a callout or quote: out of it, never joining the callout above.
  if ($cut.depth < $from.depth - 1) {
    const container = $from.node($cut.depth + 1);
    if (!isCallout(container) && container.type.name !== "blockquote") return null;
    return liftFirstBlock(tr, $cut.pos)?.scrollIntoView() ?? null;
  }

  const block = $from.parent;
  const start = $from.before();
  const end = visibleEnd(state.doc, before, $cut.pos - before.nodeSize);
  const line = end instanceof TextSelection ? end.$from.parent : null;
  if (line && canJoinLines(line, block)) {
    tr.delete(start, start + block.nodeSize).insert(end.from, block.content);
    return tr.setSelection(TextSelection.create(tr.doc, end.from)).scrollIntoView();
  }
  if (block.content.size === 0) tr.delete(start, start + block.nodeSize);
  return tr.setSelection(end.map(tr.doc, tr.mapping)).scrollIntoView();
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
    // ProseMirror lifts a toggle's line out and makes the next block its line. An empty block it
    // simply deletes.
    if (!isToggle(after) || $from.parent.content.size === 0) return null;
  }
  const { tr } = state;

  if (isToggle(after)) {
    return tr.replaceWith($cut.pos, $cut.pos + after.nodeSize, after.content).scrollIntoView();
  }
  if (after.isTextblock) {
    const block = $from.parent;
    if (canJoinLines(block, after) || after.content.size === 0) {
      tr.delete($cut.pos, $cut.pos + after.nodeSize).insert($from.pos, after.content);
      return tr.setSelection(TextSelection.create(tr.doc, $from.pos)).scrollIntoView();
    }
  }
  if (isCallout(after) || after.type.name === "blockquote") {
    const lifted = liftFirstBlock(tr, $cut.pos);
    if (lifted) return lifted.scrollIntoView();
  }
  return tr.setSelection(NodeSelection.create(tr.doc, $cut.pos)).scrollIntoView();
}
