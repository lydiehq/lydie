import { Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { CellSelection, handlePaste } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

// The node again as an object of its own, and all in it. The Yjs binding knows blocks by their objects:
// with one object in two places it takes one for the other, and what someone else types in one of them at
// the same time is lost. `Node.copy` gives the same object when the content is the same.
export const copyOf = (node: ProseMirrorNode): ProseMirrorNode =>
  node.isText ? node : node.type.create(node.attrs, copiesOf(node.content), node.marks);

export const copiesOf = (content: Fragment): Fragment => Fragment.from(content.content.map(copyOf));

// prosemirror-tables fills selected cells with the pasted ones over and over.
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

// Content that is there twice without a command of ours: a block dragged with Alt, and repeated cells.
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
