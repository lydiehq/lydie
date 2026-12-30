import { EditorState } from "prosemirror-state";
import type { Transaction } from "prosemirror-state";

// The state `tr` leads to, for a command to look at or run on, without the plugins: a plugin's
// `apply` may act outside the state (a Yjs binding writes the document there), and this state is
// never the session's.
export function stateAfter(state: EditorState, tr: Transaction): EditorState {
  return EditorState.create({
    schema: state.schema,
    doc: tr.doc,
    selection: tr.selection,
    storedMarks: tr.storedMarks,
  });
}
