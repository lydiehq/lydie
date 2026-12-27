// What the top bar, the commands and the selection action share with the margin: each tab's
// editor and whether resolved ones are shown. The margin (an editor overlay) publishes its editor
// per tab.
import type { Editor } from "@lydie/plugin-api/editor";

const editors = new Map<string, Editor>();
const resolvedShown = new Set<string>();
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

export function setResolvedShown(tabId: string, shown: boolean): void {
  if (shown) resolvedShown.add(tabId);
  else resolvedShown.delete(tabId);
  emit();
}

export const resolvedShownIn = (tabId: string | null) => !!tabId && resolvedShown.has(tabId);

// Device setting: whether comments are shown, in the text and beside it.
export const SHOWN_KEY = "shown";
