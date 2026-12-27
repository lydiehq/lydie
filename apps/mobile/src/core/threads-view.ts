// What the editor of a page and its sheet of comments tell each other: they are two screens.
import type { ThreadAnchor } from "@lydie/contract";
import { useSyncExternalStore } from "react";

export type ThreadsView = {
  // The passage a new comment is about.
  draft: ThreadAnchor | null;
  // The thread that is open in the sheet.
  current: string | null;
  // Threads whose passage is not in the page any more.
  unplaced: readonly string[];
};

const NOTHING: ThreadsView = { draft: null, current: null, unplaced: [] };

const views = new Map<string, ThreadsView>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};

export const threadsView = {
  get: (documentId: string): ThreadsView => views.get(documentId) ?? NOTHING,
  set(documentId: string, next: Partial<ThreadsView>) {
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

export function useThreadsView(documentId: string): ThreadsView {
  return useSyncExternalStore(subscribe, () => threadsView.get(documentId));
}
