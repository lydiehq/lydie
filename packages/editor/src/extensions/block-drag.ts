import type { Slice } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

import { BlockSelection } from "./block-selection";
import type { BlockRange } from "./columns";

// The blocks a drag from the block handle moves, recorded when it starts. The drop, the drop line
// and the dimming read this rather than the selection, which other plugins may change: a selected
// table becomes a selection of its cells (prosemirror-tables), whose from/to are its last cell's.

type DragSource = { range: BlockRange; decorations: DecorationSet };

// ProseMirror's `dragging` with the node its own drop deletes (not in its types).
type Dragging = { slice: Slice; move: boolean; node?: NodeSelection };

const blockDragKey = new PluginKey<DragSource | null>("lydieBlockDrag");

// The toolbar over a selection. TipTap hides it when a drag starts in the page, and the handle is outside that: it
// stayed over the page, and nothing could be dropped under it.
export const bubbleMenuKey = new PluginKey("lydieBubbleMenu");

// Whole sibling blocks: one node, or several of one parent.
export function dragBlocks(view: EditorView, range: BlockRange) {
  const { doc } = view.state;
  const node = doc.nodeAt(range.from);
  const single = node !== null && range.from + node.nodeSize === range.to;
  const selection = single
    ? NodeSelection.create(doc, range.from)
    : BlockSelection.create(doc, range.from, range.to);
  const dragging: Dragging = { slice: selection.content(), move: true };
  // Without it ProseMirror's own drop deletes the selection, which suits several blocks too.
  if (selection instanceof NodeSelection) dragging.node = selection;
  view.dragging = dragging;
  view.dispatch(
    view.state.tr
      .setSelection(selection)
      .setMeta(blockDragKey, range)
      .setMeta(bubbleMenuKey, "hide")
      .setMeta("addToHistory", false),
  );
}

// Not an edit: no undo step, nothing saved.
export function endBlockDrag(view: EditorView) {
  if (!blockDragKey.getState(view.state)) return;
  view.dispatch(view.state.tr.setMeta(blockDragKey, null).setMeta("addToHistory", false));
}

// What a drag that moves blocks moves: the recorded range, or the block node ProseMirror drags
// by itself (a draggable node grabbed directly).
export function draggedBlocks(view: EditorView): BlockRange | null {
  if (!view.dragging?.move) return null;
  const recorded = blockDragKey.getState(view.state);
  if (recorded) return recorded.range;
  const { node } = view.dragging as Dragging;
  return node?.node.isBlock ? { from: node.from, to: node.to } : null;
}

function decorate(state: EditorState, range: BlockRange) {
  const decorations: Decoration[] = [];
  state.doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (pos < range.from || pos + node.nodeSize > range.to) return true;
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "lydie-drag-source" }));
    return false;
  });
  return DecorationSet.create(state.doc, decorations);
}

// Keeps the range through changes made during the drag (a collaborator's), and dims the blocks
// (`.lydie-drag-source`). Blocks that moved or went end the drag's record.
export const blockDrag = () =>
  new Plugin<DragSource | null>({
    key: blockDragKey,
    state: {
      init: () => null,
      apply(tr: Transaction, source: DragSource | null, _old: EditorState, state: EditorState) {
        const range = tr.getMeta(blockDragKey) as BlockRange | null | undefined;
        if (range !== undefined)
          return range ? { range, decorations: decorate(state, range) } : null;
        if (!source || !tr.docChanged) return source;
        const from = tr.mapping.map(source.range.from, 1);
        const to = tr.mapping.map(source.range.to, -1);
        if (from >= to) return null;
        return { range: { from, to }, decorations: source.decorations.map(tr.mapping, tr.doc) };
      },
    },
    props: {
      decorations: (state) => blockDragKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
