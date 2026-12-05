import type { NodeRange } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

// The blocks an embed can take the place of: those the selection spans (a selected block, or the
// caret's block), widened to the nearest level that may hold an embed, so a list item stands for
// its whole list and a table cell for its table.
export function embeddableRange(state: EditorState): { from: number; to: number } | null {
  const embed = state.schema.nodes.embed;
  if (!embed) return null;
  const { selection, doc } = state;
  let range: NodeRange | null =
    selection instanceof NodeSelection
      ? doc.resolve(selection.from).blockRange(doc.resolve(selection.to))
      : selection.$from.blockRange(selection.$to);
  while (range && !range.parent.canReplaceWith(range.startIndex, range.endIndex, embed)) {
    if (range.depth === 0) return null;
    range = doc
      .resolve(range.$from.before(range.depth))
      .blockRange(doc.resolve(range.$to.after(range.depth)));
  }
  return range ? { from: range.start, to: range.end } : null;
}
