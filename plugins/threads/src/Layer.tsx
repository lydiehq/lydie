import { assembleThreads, useDeviceSetting, useOps, useQuery } from "@lydie/plugin-api";
import type { EditorOverlayProps } from "@lydie/plugin-api";
import { TextSelection, useEditorState } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";
import { useScreen } from "@lydie/plugin-api/screens";
import type { CommentsThread } from "@lydie/plugin-api/screens";
import { useEffect, useMemo, useState } from "react";

import { commentsOf } from "./comments.ts";
import { activeOf, NO_FOCUS, threadsKey, threadsState } from "./extension.ts";
import type { Focus, Marked, ThreadsMeta } from "./extension.ts";
import { Margin } from "./Margin.tsx";
import type { MarginItem } from "./Margin.tsx";
import { closeDraft, commentsBeside, openThread } from "./screen.ts";
import { commentsIn, editorOf, nextDraftSeq, setComments, setEditor, SHOWN_KEY } from "./store.ts";
import { anchorAt, docText } from "./text.ts";
import { Composer } from "./ThreadCard.tsx";

// How long after the last local edit a moved passage is saved as its thread's anchor.
const SAVE_AFTER_MS = 1500;

// Mounted once per editor: feeds the document's open threads to the editor (the highlighted
// passages), keeps their anchors up to date while the text is edited, and shows the comments
// beside the text with the one being written.
export function ThreadsLayer({ editor, docId, tabId }: EditorOverlayProps) {
  const ops = useOps();
  const { data, isLoading } = useQuery("thread.list", { documentId: docId });
  const threads = useMemo(() => commentsOf(assembleThreads(data)), [data]);
  const [shown, setShown] = useDeviceSetting(SHOWN_KEY, true);
  const [state, dispatch] = useScreen(commentsBeside(editor), docId);

  // From when the page's comments are here for good. The screen is ready before it has them.
  const [isRead, setRead] = useState(false);
  const count = threads.filter((thread) => !thread.resolvedAt).length;
  if (!isRead && !isLoading && state.phase !== "loading" && state.threads.length === count)
    setRead(true);

  const marked = useMemo(
    () =>
      shown
        ? threads.flatMap((t): Marked[] =>
            t.anchor && !t.resolvedAt ? [{ id: t.id, kind: t.kind, anchor: t.anchor }] : [],
          )
        : [],
    [threads, shown],
  );
  useEffect(() => mark(editor, marked), [editor, marked]);

  useEffect(() => {
    if (!tabId) return;
    setEditor(tabId, editor);
    return () => setEditor(tabId, null);
  }, [editor, tabId]);
  useEffect(() => {
    if (tabId) setComments(tabId, { state, dispatch });
  }, [tabId, state, dispatch]);
  useEffect(() => {
    if (tabId) return () => setComments(tabId, null);
  }, [tabId]);

  const view = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const state = current ? threadsState(current.state) : null;
      return { focus: state?.focus ?? NO_FOCUS, ranges: state?.ranges };
    },
  });
  const focus: Focus = view.focus;
  const draft = focus.kind === "drafting" ? focus : null;

  // Starting a comment while comments are hidden shows them again.
  useEffect(() => {
    if (draft && !shown) setShown(true);
  }, [draft, shown, setShown]);

  // A passage that was edited here becomes its thread's anchor, so the thread stays on it for
  // everyone else and after a reload. Changes that came from elsewhere are not ours to save.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      if (editor.isDestroyed || !editor.isEditable) return;
      const state = threadsState(editor.state);
      const text = docText(editor.state.doc);
      for (const thread of state.threads) {
        const range = state.ranges.get(thread.id);
        const anchor = range && anchorAt(text, range);
        if (!anchor || anchor.quote === thread.anchor.quote) continue;
        void ops.thread.setAnchor({ id: thread.id, anchor }, { history: false }).catch(() => {});
      }
    };
    const onTransaction = ({
      transaction,
    }: {
      transaction: { docChanged: boolean; getMeta(key: string): unknown };
    }) => {
      if (!transaction.docChanged || transaction.getMeta("y-sync$")) return;
      clearTimeout(timer);
      timer = setTimeout(save, SAVE_AFTER_MS);
    };
    editor.on("transaction", onTransaction);
    return () => {
      clearTimeout(timer);
      editor.off("transaction", onTransaction);
    };
  }, [editor, ops]);

  // Open ones, then resolved ones when asked for; nothing while comments are hidden.
  const placed =
    (resolved: boolean) =>
    (thread: CommentsThread): MarginItem => ({
      thread,
      resolved,
      range: view.ranges?.get(thread.id) ?? null,
    });
  const items: MarginItem[] = shown
    ? [...state.threads.map(placed(false)), ...(state.resolved?.threads ?? []).map(placed(true))]
    : [];
  const { compose } = state;
  const cancel = () => {
    dispatch({ type: "typeComment", text: "" });
    closeDraft(editor);
  };

  return (
    <Margin
      editor={editor}
      items={items}
      isRead={isRead}
      active={activeOf(focus)}
      open={(id) => (id ? dispatch({ type: "openThread", thread: id }) : openThread(editor, null))}
      dispatch={dispatch}
      draft={
        draft && compose
          ? {
              onPage: !draft.anchor,
              key: draft.seq,
              content: (
                <Composer
                  key={draft.seq}
                  field={compose}
                  buttons="always"
                  autoFocus
                  onType={(text) => dispatch({ type: "typeComment", text })}
                  onCancel={cancel}
                  onSubmit={() => dispatch({ type: "sendComment" })}
                />
              ),
            }
          : null
      }
    />
  );
}

function mark(editor: Editor, threads: readonly Marked[]) {
  if (editor.isDestroyed) return;
  const meta: ThreadsMeta = { threads };
  editor.view.dispatch(editor.state.tr.setMeta(threadsKey, meta).setMeta("addToHistory", false));
}

// Every comment starts with an empty field. False: this person may not comment.
function clearField(tabId: string | null): boolean {
  const comments = commentsIn(tabId);
  if (!comments?.state.compose) return false;
  comments.dispatch({ type: "typeComment", text: "" });
  return true;
}

// Starts a comment on the selected text (the selection toolbar's button).
export function startDraft(editor: Editor, tabId: string | null) {
  const { from, to } = editor.state.selection;
  const anchor = anchorAt(docText(editor.state.doc), { from, to });
  if (!anchor || !clearField(tabId)) return;
  // The passage is marked as the draft's and the selection let go, so the selection toolbar
  // makes room for the field.
  const meta: ThreadsMeta = {
    draft: { kind: "drafting", seq: nextDraftSeq(), anchor, range: { from, to } },
  };
  editor.view.dispatch(
    editor.state.tr
      .setMeta(threadsKey, meta)
      .setMeta("addToHistory", false)
      .setSelection(TextSelection.create(editor.state.doc, to)),
  );
}

// Starts a comment on the page as a whole (the top bar, the command).
export function startPageDraft(tabId: string | null) {
  const editor = editorOf(tabId);
  if (!editor || !clearField(tabId)) return;
  const meta: ThreadsMeta = {
    draft: { kind: "drafting", seq: nextDraftSeq(), anchor: null, range: null },
  };
  editor.view.dispatch(editor.state.tr.setMeta(threadsKey, meta).setMeta("addToHistory", false));
}
