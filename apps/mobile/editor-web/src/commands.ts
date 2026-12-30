import { blockTypeActions, getActiveBlockType } from "@lydie/editor";
import type { Editor } from "@lydie/editor";
import { redoDepth, undoDepth } from "@tiptap/pm/history";

import type { EditorCommand, EditorFormatState } from "../../src/editor/protocol.ts";

const MARKS = ["bold", "italic", "strike", "code", "highlight", "link"];

const listItem = (editor: Editor) =>
  editor.isActive("taskItem") ? "taskItem" : editor.isActive("listItem") ? "listItem" : null;

export function runCommand(editor: Editor, command: EditorCommand) {
  const chain = () => editor.chain().focus();
  switch (command) {
    case "focus":
      // The view's own: TipTap's command waits a frame, and iOS opens the keyboard only at once.
      return editor.view.focus();
    case "blur":
      return editor.view.dom.blur();
  }
  if (!editor.isEditable) return;
  switch (command) {
    case "bold":
      return chain().toggleBold().run();
    case "italic":
      return chain().toggleItalic().run();
    case "strike":
      return chain().toggleStrike().run();
    case "code":
      return chain().toggleCode().run();
    case "blockquote":
      return chain().toggleBlockquote().run();
    case "undo":
      return chain().undo().run();
    case "redo":
      return chain().redo().run();
    case "indent":
    case "outdent": {
      const item = listItem(editor);
      if (!item) return;
      return command === "indent"
        ? chain().sinkListItem(item).run()
        : chain().liftListItem(item).run();
    }
    default: {
      // "Turn into", as the web app's toolbar does it: what hangs under a line comes along.
      const active = getActiveBlockType(editor).id === command;
      const id = active ? "paragraph" : command;
      blockTypeActions.find((action) => action.id === id)?.run(editor);
    }
  }
}

export function formatState(editor: Editor, docId: string): EditorFormatState {
  const item = listItem(editor);
  return {
    docId,
    focused: editor.isFocused,
    marks: MARKS.filter((mark) => editor.isActive(mark)),
    block: getActiveBlockType(editor).id,
    hasSelection: !editor.state.selection.empty,
    canUndo: undoDepth(editor.state) > 0,
    canRedo: redoDepth(editor.state) > 0,
    canIndent: item !== null && editor.can().sinkListItem(item),
    canOutdent: item !== null && editor.can().liftListItem(item),
  };
}
