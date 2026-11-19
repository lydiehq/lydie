/* oxlint-disable jsx-a11y/prefer-tag-over-role -- the card is a non-modal FloatingCard, not a <dialog>; the bar is a status line (as the agent bar over a collection), not a form's <output> */
// The pencil in the page: a card for the passage that was clicked, and a bar above the text while
// a page has passages in pencil. Both say which agent wrote them, and let someone who may edit
// the page keep them (ink) or erase them.
import { assembleThreads, useApp, useBackend, useOps, useQuery } from "@lydie/plugin-api";
import type { DocumentSlotProps, Thread } from "@lydie/plugin-api";
import { useEditorState } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";
import { BotAvatar, Button, FloatingCard } from "@lydie/plugin-api/ui";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { threadsState } from "./extension.ts";
import { erase, passages, pencilOf, writersOf } from "./pencil.ts";
import { authorOf, timeOf } from "./people.ts";
import { editorOf, subscribe } from "./store.ts";
import type { Range } from "./text.ts";
import { AuthorAvatar, useAuthors } from "./ThreadCard.tsx";

function rectOf(editor: Editor, range: Range): DOMRect | null {
  if (editor.isDestroyed) return null;
  const size = editor.state.doc.content.size;
  if (range.from > size || range.to > size) return null;
  const start = editor.view.coordsAtPos(range.from);
  const end = editor.view.coordsAtPos(range.to, -1);
  return new DOMRect(start.left, start.top, 1, Math.max(1, end.bottom - start.top));
}

function useFail() {
  const app = useApp();
  return (title: string) => (error: unknown) =>
    app.notify({
      title,
      ...(error instanceof Error ? { description: error.message } : {}),
      kind: "error",
    });
}

// Under the passage that was clicked: who wrote it and when, with Keep and Erase.
export function PencilCard({
  editor,
  thread,
  onClose,
}: {
  editor: Editor;
  thread: Thread;
  onClose: () => void;
}) {
  const ops = useOps();
  const fail = useFail();
  const members = useAuthors();
  const author = authorOf(thread.createdBy, members);
  const id = thread.id;
  const anchor = useCallback(() => {
    const range = threadsState(editor.state).ranges.get(id);
    return range ? rectOf(editor, range) : null;
  }, [editor, id]);

  const keep = () => {
    onClose();
    void ops.thread.resolve({ id }).catch(fail("Could not keep the passage"));
  };
  const eraseIt = () => {
    const range = threadsState(editor.state).ranges.get(id);
    onClose();
    if (!range || !erase(editor, [range])) return;
    // The text comes back with the editor's undo; the passage then reads as ink.
    void ops.thread.resolve({ id }, { history: false }).catch(fail("Could not erase the passage"));
  };

  return (
    <FloatingCard
      anchor={anchor}
      role="dialog"
      aria-label="Written in pencil"
      className="w-[280px] gap-2 p-3"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onClose();
          editor.view.focus();
        }
      }}
    >
      <div className="flex items-center gap-2 text-xs">
        <AuthorAvatar author={author} />
        <p className="flex min-w-0 grow items-baseline gap-1.5">
          <span className="min-w-0 truncate font-medium text-gray-900">{author.name}</span>
          <time dateTime={thread.createdAt} className="shrink-0 text-gray-500">
            {timeOf(thread.createdAt)}
          </time>
        </p>
      </div>
      <p className="text-xs text-gray-500">Wrote this in pencil. Nobody has gone over it yet.</p>
      {editor.isEditable && (
        <div className="flex justify-end gap-1">
          <Button size="xs" variant="ghost" onPress={eraseIt}>
            Erase
          </Button>
          <Button size="xs" variant="secondary" onPress={keep} autoFocus>
            Keep
          </Button>
        </div>
      )}
    </FloatingCard>
  );
}

// Above the text while the page has passages in pencil: "Claude wrote 3 passages in pencil", with
// Keep all and Erase all for someone who may edit the page.
export function PencilBar({ docId, tab }: DocumentSlotProps) {
  const app = useApp();
  const backend = useBackend();
  const fail = useFail();
  const { data } = useQuery("thread.list", { documentId: docId });
  const open = useMemo(() => pencilOf(assembleThreads(data)), [data]);
  const tabId = tab?.id ?? null;
  const editor = useSyncExternalStore(subscribe, () => editorOf(tabId) ?? null);
  // The passages the editor has found in the text: one whose text is gone is not counted.
  const found = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current) return null;
      const { ranges } = threadsState(current.state);
      return open.filter((t) => ranges.has(t.id)).map((t) => t.id);
    },
    equalityFn: (a, b) => (a ?? []).join() === (b ?? []).join(),
  });
  const level = useQuery("doc.access", { id: docId }).data[0]?.level ?? null;
  const shown = found ? open.filter((t) => found.includes(t.id)) : open;
  if (shown.length === 0) return null;

  // Local workspaces have no access rows: everything is the person's own.
  const editable = level !== "view" && level !== "comment" && (!editor || editor.isEditable);
  const writers = writersOf(shown);
  const scope = tabId ?? app.historyScope();

  const keepAll = () => {
    void backend
      .transaction(
        "Keep pencil",
        async (tx) => {
          for (const thread of open) await tx.thread.resolve({ id: thread.id });
        },
        { scope },
      )
      .catch(fail("Could not keep the passages"));
  };
  const eraseAll = () => {
    if (!editor) return;
    const { ranges } = threadsState(editor.state);
    const erased = shown.filter((t) => ranges.has(t.id));
    if (
      !erase(
        editor,
        erased.map((t) => ranges.get(t.id)!),
      )
    )
      return;
    void backend
      .transaction(
        "Erase pencil",
        async (tx) => {
          for (const thread of erased) await tx.thread.resolve({ id: thread.id });
        },
        { history: false },
      )
      .catch(fail("Could not erase the passages"));
  };

  return (
    <div
      role="status"
      aria-label="Pencil"
      data-testid="pencil-bar"
      className="mt-2 mb-4 flex items-center gap-2 rounded-lg bg-gray-950/[0.03] py-1 pr-1 pl-2 text-sm text-gray-600"
    >
      <BotAvatar seed={`agent:${(writers.app ?? "agent").toLowerCase()}`} size={18} />
      <span className="min-w-0 grow truncate">
        <span className="font-medium text-gray-900">{writers.name}</span> wrote{" "}
        {passages(shown.length)} in pencil
      </span>
      {editable && (
        <>
          <Button size="xs" variant="ghost" onPress={keepAll}>
            Keep all
          </Button>
          {editor && (
            <Button size="xs" variant="ghost" onPress={eraseAll}>
              Erase all
            </Button>
          )}
        </>
      )}
    </div>
  );
}
