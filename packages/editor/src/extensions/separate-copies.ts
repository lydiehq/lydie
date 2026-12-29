import { copiesOf, copyOf } from "@lydie/plume";
import { Extension } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { CellSelection, handlePaste } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

// prosemirror-tables fills selected cells with the pasted ones over and over, and takes the paste before
// Plume, which would make them separate.
function pasteIntoCells(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  if (!(view.state.selection instanceof CellSelection)) return false;
  const dispatch = (tr: Transaction) => {
    if (tr.docChanged && tr.selection instanceof CellSelection) {
      const { $anchorCell, $headCell } = tr.selection;
      tr.selection.forEachCell(
        (cell, pos) => void tr.replaceWith(pos, pos + cell.nodeSize, copyOf(cell)),
      );
      tr.setSelection(CellSelection.create(tr.doc, $anchorCell.pos, $headCell.pos));
    }
    view.dispatch(tr);
  };
  return handlePaste({ state: view.state, dispatch } as EditorView, event, slice);
}

// What is dragged is the page's own nodes: with Alt they stay where they were too, and the Yjs binding would
// take one for the other (Plume's `copyOf`).
export const SeparateCopies = Extension.create({
  name: "separateCopies",
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        transformPasted: (slice) =>
          new Slice(copiesOf(slice.content), slice.openStart, slice.openEnd),
        handlePaste: pasteIntoCells,
      },
    }),
  ],
});
