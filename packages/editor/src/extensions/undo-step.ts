import { closeHistory } from "@tiptap/pm/history";
import type { EditorState, Transaction } from "@tiptap/pm/state";

type UndoManager = { stopCapturing?: () => void };

// Makes `tr` the start of its own undo step, however soon it follows the last change. Both
// histories otherwise merge changes made close together: ProseMirror's (local documents) and
// Yjs's (collaborative ones, found by its plugin's name so local windows never load Yjs).
export function startUndoStep(state: EditorState, tr: Transaction): Transaction {
  for (const plugin of state.plugins) {
    if ((plugin as unknown as { key: string }).key !== "y-undo$") continue;
    (
      plugin.getState(state) as { undoManager?: UndoManager } | undefined
    )?.undoManager?.stopCapturing?.();
  }
  return closeHistory(tr);
}
