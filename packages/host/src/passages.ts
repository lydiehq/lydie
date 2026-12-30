import type { CommentsPorts, CommentsView } from "@lydie/contract/screens";

const NOTHING: CommentsView = { draft: null, current: null, unplaced: [] };

export type Passages = {
  of(pageId: string): CommentsPorts["view"];
  // A draft and its passage are a page's text: they go with the account, also what a sheet that is still open
  // would leave.
  clear(): void;
};

// What the editor of a page and its sheet of comments tell each other: they are two screens.
export function createPassages(): Passages {
  const views = new Map<string, CommentsView>();
  let account = 0;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const get = (pageId: string) => views.get(pageId) ?? NOTHING;
  return {
    of(pageId) {
      const of = account;
      return {
        getSnapshot: () => (of === account ? get(pageId) : NOTHING),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        set(next) {
          if (of !== account) return;
          views.set(pageId, { ...get(pageId), ...next });
          tell();
        },
      };
    },
    clear() {
      account++;
      views.clear();
      tell();
    },
  };
}
