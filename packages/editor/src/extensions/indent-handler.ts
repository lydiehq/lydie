import { Extension } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";

import { wholeTable } from "./table-tools";

// Tab and Shift-Tab are Plume's preset's (plume.ts, PlumeIndentKeys): list items nest and lift,
// elsewhere a tab is typed or removed, a selected node is never typed over (LYD-378), blocks move
// into and out of toggles. What the preset cannot see is here: a selected table, a CellSelection
// of all its cells, puts the caret in its first cell instead of the table's own Tab adding a row.
export const IndentHandler = Extension.create({
  name: "indentHandler",

  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        const { selection } = editor.state;
        if (!wholeTable(selection)) return false;
        const first = Selection.near(editor.state.doc.resolve(selection.$anchorCell.start(-1)));
        editor.view.dispatch(editor.state.tr.setSelection(first));
        return true;
      },
    };
  },
});
