import { queries } from "@lydie/store";
import { useRouter } from "expo-router";
import { useMemo } from "react";

import { useAccount, useCore, useLive } from "./react";
import { commentDecorations, followPassages, pageThreads, threadAccess } from "./threads";
import type { PageThreads, ThreadAccess } from "./threads";
import type { EditorComments } from "./threads-editor";
import { threadsView, useThreadsView } from "./threads-view";

export type PageComments = {
  threads: PageThreads;
  access: ThreadAccess;
  isLoading: boolean;
};

const NOBODY: ThreadAccess = { comment: false, moderate: false };

// The comments of a page, live. Nothing on the notes on this phone, as in the web's folders.
export function usePageComments(documentId: string): PageComments {
  const { hosted } = useCore();
  const rows = useLive(hosted ? queries.threads(documentId) : null);
  const access = useLive(hosted ? queries.myAccess(documentId) : null);
  const page = useLive(hosted ? queries.getDoc(documentId, { includeBody: false }) : null);
  const found = page.data[0]?.document;
  const threads = useMemo(() => pageThreads(rows.data), [rows.data]);
  return {
    threads,
    access:
      found && !found.deletedAt && !access.isLoading ? threadAccess(access.data[0]?.level) : NOBODY,
    isLoading: hosted !== null && rows.isLoading,
  };
}

export function useMe(): string | null {
  const account = useAccount();
  return account.status === "signed-out" ? null : account.user.id;
}

// `thread`: opened in the sheet. `isNew`: with the field for a new comment, about the draft's passage.
export function useOpenComments() {
  const router = useRouter();
  return (documentId: string, to: { thread?: string; isNew?: boolean } = {}) =>
    router.push({
      pathname: "/threads",
      params: {
        page: documentId,
        ...(to.thread ? { thread: to.thread } : {}),
        ...(to.isNew ? { new: "1" } : {}),
      },
    });
}

// What the page's editor is given (threads-editor.ts).
export function useCommentsInEditor(
  documentId: string,
  { threads, access }: PageComments,
  editable: boolean,
): EditorComments {
  const core = useCore();
  const open = useOpenComments();
  const { current } = useThreadsView(documentId);
  const decorations = useMemo(() => commentDecorations(threads, current), [threads, current]);
  return {
    decorations,
    onUnplaced: (unplaced) => threadsView.set(documentId, { unplaced }),
    onOpen: (thread) => open(documentId, { thread }),
    onComment: access.comment
      ? (draft) => {
          threadsView.set(documentId, { draft });
          open(documentId, { isNew: true });
        }
      : null,
    onEdited: editable
      ? (passages) => {
          followPassages(core, threads, passages).catch((error: unknown) =>
            console.warn("Keeping comments on their text", error),
          );
        }
      : null,
  };
}
