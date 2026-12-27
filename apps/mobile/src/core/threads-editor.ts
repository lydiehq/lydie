// What a hosted page's native editor is given for comments, and says back. `HostedEditor` reads it
// with `useEditorComments()`; AGENTS.md, "Comments", has the native side.
import type { ThreadAnchor } from "@lydie/contract";
import { createContext, use } from "react";

import type { CommentDecoration } from "./threads";

export type EditorComments = {
  // For the engine's `decorate(session, "comments", json)`, each time this array is another one, and
  // once the page is open.
  decorations: readonly CommentDecoration[];
  // `Update.unplaced` of that call.
  onUnplaced(threadIds: readonly string[]): void;
  // A tap on a passage: the `id` of its decoration.
  onOpen(threadId: string): void;
  // "Comment" in the edit menu, with the engine's `quote(session)`. Null: this person may not comment,
  // so the menu has no such item.
  onComment: ((passage: ThreadAnchor) => void) | null;
  // Some time after this person edited the text of marked passages: how each reads now, the engine's
  // `quote(session, range)` of its decoration. Null: nobody asks.
  onEdited: ((passages: readonly ({ id: string } & ThreadAnchor)[]) => void) | null;
};

export const EditorCommentsContext = createContext<EditorComments | null>(null);

export const useEditorComments = (): EditorComments | null => use(EditorCommentsContext);
