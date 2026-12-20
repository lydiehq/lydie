import { Fragment, Slice } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

// Plain text as the native editors paste it: one paragraph per line, or the text as it is in
// code and on one line.
export function pasteText(state: EditorState, text: string): Transaction | null {
  if (!text) return null;
  const { schema } = state;
  const parent = state.selection.$from.parent;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const textblock = schema.topNodeType.contentMatch.defaultType;
  if (lines.length === 1 || parent.type.spec.code || !textblock?.isTextblock) {
    return state.tr.insertText(lines.join("\n"));
  }
  const blocks = lines.map((line) => textblock.create(null, line ? schema.text(line) : null));
  return state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1));
}
