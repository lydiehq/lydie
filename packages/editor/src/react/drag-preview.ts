import type { Editor } from "@tiptap/core";
import type { NodeRangeSelection } from "@tiptap/extension-node-range";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";

import { setDragSource } from "../extensions/drag-feedback";
import { gapLine, setDragGrab } from "../extensions/drop-target";

// The sibling blocks `selection` covers when it covers more than one and the block at `pos` is
// among them (or inside one): as in Notion, a handle in a selection drags all of it. A selection
// that ends at the very start of a block leaves that block out, as a triple click's does.
export function selectedBlocksAt(doc: ProseMirrorNode, selection: Selection, pos: number) {
  const node = doc.nodeAt(pos);
  if (selection.empty || !node) return null;
  const { $from } = selection;
  let { $to } = selection;
  while ($to.depth > 0 && $to.parentOffset === 0 && $to.before() > $from.pos) {
    $to = doc.resolve($to.before());
  }
  const range = $from.blockRange($to);
  if (!range || range.endIndex - range.startIndex < 2) return null;
  // Columns move by their blocks, a table's rows by its own grips.
  if (range.parent.type.name === "columnList" || range.parent.type.spec.tableRole) return null;
  if (pos < range.start || pos + node.nodeSize > range.end) return null;
  return { from: range.start, to: range.end, depth: range.depth };
}

// Runs after TipTap's dragstart, which drags only the block under the handle and has replaced
// the selection (`before` is the one it found). `NodeRange` comes in with the drag handle's chunk.
export function dragSelectedBlocks(
  editor: Editor,
  NodeRange: typeof NodeRangeSelection,
  before: { doc: ProseMirrorNode; selection: Selection },
  pos: number,
) {
  const { view } = editor;
  const { state } = view;
  if (!view.dragging || state.doc !== before.doc) return;
  const blocks = selectedBlocksAt(state.doc, before.selection, pos);
  if (!blocks) return;
  const selection = NodeRange.create(state.doc, blocks.from, blocks.to, blocks.depth);
  view.dragging = { slice: selection.content(), move: true };
  view.dispatch(state.tr.setSelection(selection));
}

// Room around the card for its shadow: a drag image is cut at the element's box.
const SHADOW_ROOM = 16;

// Runs after TipTap's own dragstart handler (which picked the blocks, selected them and set
// `view.dragging`) and replaces its drag image, a bare clone of the blocks, with a card that lifts
// off where the blocks were. setDragImage's last call wins. The blocks themselves dim until the
// drag ends.
export function startBlockDrag(editor: Editor, event: DragEvent) {
  const { view } = editor;
  const transfer = event.dataTransfer;
  if (!transfer || !view.dragging) return;
  const { from, to } = view.state.selection;
  const blocks: HTMLElement[] = [];
  view.state.doc.nodesBetween(from, to, (node, pos) => {
    if (pos < from || pos + node.nodeSize > to) return true;
    const dom = view.nodeDOM(pos);
    if (dom instanceof HTMLElement) blocks.push(dom);
    return false;
  });
  const first = blocks[0];
  if (!first) return;

  const box = first.getBoundingClientRect();
  const outer = document.createElement("div");
  outer.style.cssText = `position: fixed; top: -10000px; left: 0; padding: ${String(SHADOW_ROOM)}px; pointer-events: none;`;
  const card = document.createElement("div");
  card.className = "editor-content lydie-drag-preview";
  card.style.width = `${String(box.width)}px`;
  for (const block of blocks) card.append(block.cloneNode(true));
  outer.append(card);
  document.body.append(outer);
  if (card.scrollHeight > card.clientHeight) card.dataset.overflow = "";
  transfer.setDragImage(
    outer,
    event.clientX - box.left + SHADOW_ROOM,
    event.clientY - box.top + SHADOW_ROOM,
  );
  setDragSource(view, { from, to });
  setDragGrab(view, event.clientX - (gapLine(view, to)?.left ?? box.left));

  const end = () => {
    outer.remove();
    // After the drop itself, which this listener runs ahead of and which still reads it.
    setTimeout(() => setDragGrab(view, null));
    if (!editor.isDestroyed) setDragSource(view, null);
    document.removeEventListener("dragend", end, true);
    document.removeEventListener("drop", end, true);
  };
  document.addEventListener("dragend", end, true);
  document.addEventListener("drop", end, true);
}
