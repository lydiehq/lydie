// What the editor of a page and its sheet of comments tell each other: they are two screens.
import type { CommentsPorts, CommentsView } from "@lydie/contract/screens";
import { useSyncExternalStore } from "react";

const NOTHING: CommentsView = { draft: null, current: null, unplaced: [] };

const views = new Map<string, CommentsView>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};

export const threadsView = {
  get: (documentId: string): CommentsView => views.get(documentId) ?? NOTHING,
  set(documentId: string, next: Partial<CommentsView>) {
    views.set(documentId, { ...threadsView.get(documentId), ...next });
    tell();
  },
  // Another workspace opens: a draft's passage is a page's text.
  clear() {
    views.clear();
    tell();
  },
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useThreadsView(documentId: string): CommentsView {
  return useSyncExternalStore(subscribe, () => threadsView.get(documentId));
}

// For the sheet's driver.
export const threadsViewOf = (documentId: string): CommentsPorts["view"] => ({
  getSnapshot: () => threadsView.get(documentId),
  subscribe,
  set: (next) => threadsView.set(documentId, next),
});
