import type { CommentsPorts, CommentsView } from "@lydie/contract/screens";

const NOTHING: CommentsView = { draft: null, current: null, unplaced: [] };

export type Passages = {
  of(pageId: string): CommentsPorts["view"];
  // A draft's passage is a page's text: it goes with the account.
  clear(): void;
};

// What the editor of a page and its sheet of comments tell each other: they are two screens.
export function createPassages(): Passages {
  const views = new Map<string, CommentsView>();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const get = (pageId: string) => views.get(pageId) ?? NOTHING;
  return {
    of: (pageId) => ({
      getSnapshot: () => get(pageId),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      set(next) {
        views.set(pageId, { ...get(pageId), ...next });
        tell();
      },
    }),
    clear() {
      views.clear();
      tell();
    },
  };
}
