import { Fragment, Slice } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

// Plain text as prosemirror-view pastes it by default: a paragraph per line, blank lines
// dropped, in the marks at the caret; in code, the text as it is.
export function pasteText(state: EditorState, text: string): Transaction | null {
  if (!text) return null;
  const { schema } = state;
  const { $from } = state.selection;
  const textblock = schema.topNodeType.contentMatch.defaultType;
  if ($from.parent.type.spec.code || !textblock?.isTextblock) {
    return state.tr.insertText(text.replace(/\r\n?/g, "\n"));
  }
  const marks = $from.marks();
  const lines = text.split(/(?:\r\n?|\n)+/);
  const blocks = lines.map((line) =>
    textblock.create(null, line ? schema.text(line, marks) : null),
  );
  return state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1));
}
