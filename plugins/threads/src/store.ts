// What the top bar, the commands and the selection action share with the margin: each tab's editor
// and its comments. The margin (an editor overlay) publishes them per tab.
import type { Editor } from "@lydie/plugin-api/editor";
import type { CommentsAction, CommentsState } from "@lydie/plugin-api/screens";

// The shared screen beside an editor (screen.ts): what it shows, and what can be done.
export type Comments = {
  state: CommentsState;
  dispatch: (action: CommentsAction) => void;
};

const editors = new Map<string, Editor>();
const screens = new Map<string, Comments>();
const listeners = new Set<() => void>();
let seq = 0;

const emit = () => {
  for (const listener of [...listeners]) listener();
};

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setEditor(tabId: string, editor: Editor | null): void {
  if (editor) editors.set(tabId, editor);
  else editors.delete(tabId);
  emit();
}

export const editorOf = (tabId: string | null) => (tabId ? editors.get(tabId) : undefined);

// A new draft starts with an empty field: its own key.
export const nextDraftSeq = () => ++seq;

export function setComments(tabId: string, comments: Comments | null): void {
  if (comments) screens.set(tabId, comments);
  else screens.delete(tabId);
  emit();
}

export const commentsIn = (tabId: string | null) => (tabId ? screens.get(tabId) : undefined);

// Device setting: whether comments are shown, in the text and beside it.
export const SHOWN_KEY = "shown";
