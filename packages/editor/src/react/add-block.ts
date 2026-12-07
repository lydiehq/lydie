import type { EditorState } from "@tiptap/pm/state";
import { TextSelection } from "@tiptap/pm/state";

// Notion's `+` beside the block handle: an empty block below the block at `pos` (above it with
// Option/Alt), with `/` typed in it so the `/` menu opens. A block of the kind its parent takes:
// in a list, a new item of that list. An empty paragraph gets the `/` itself.
export function addBlockAt(state: EditorState, pos: number, side: "after" | "before") {
  const { doc, schema } = state;
  const node = doc.nodeAt(pos);
  if (!node || !node.isBlock) return null;
  const tr = state.tr;
  if (node.type === schema.nodes.paragraph && node.content.size === 0) {
    tr.setSelection(TextSelection.create(doc, pos + 1));
  } else {
    const $pos = doc.resolve(pos);
    const index = side === "after" ? $pos.index() + 1 : $pos.index();
    const at = side === "after" ? pos + node.nodeSize : pos;
    const paragraph = schema.nodes.paragraph!;
    const type = $pos.parent.canReplaceWith(index, index, paragraph)
      ? paragraph
      : $pos.parent.contentMatchAt(index).defaultType;
    const block = type?.createAndFill();
    if (!block || !$pos.parent.canReplaceWith(index, index, block.type)) return null;
    tr.insert(at, block);
    const inside = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
    if (!inside) return null;
    tr.setSelection(inside);
  }
  return tr.insertText("/").scrollIntoView();
}
