// The document open in the editor: loading, saving and changes from outside, as the web app's doc
// view does them without a file session or a collaborative document (plugins/editor-view's
// DocView and packages/app's editor-facilities).
import type { Editor, JSONContent, ProseMirrorNode } from "@lydie/editor";
import { EditorState } from "@lydie/editor";
import { parse, save } from "@lydie/markdown";
import type { ParseResult, SaveResult } from "@lydie/markdown";

import type { ToNativeMessage } from "../../src/editor/protocol.ts";

export const SAVE_DELAY = 400;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// Set on transactions that bring in a change from outside: not an edit to report.
const EXTERNAL = "lydie:external";

// Markdown folds a callout with "+"/"-", the editor with "open"/"closed"; `save` maps them back.
const EDITOR_FOLDS: Record<string, string> = { "+": "open", "-": "closed" };
function editorFolds(node: JSONContent): JSONContent {
  const fold = node.type === "callout" ? (node.attrs?.fold as unknown) : undefined;
  return {
    ...node,
    ...(typeof fold === "string" && EDITOR_FOLDS[fold]
      ? { attrs: { ...node.attrs, fold: EDITOR_FOLDS[fold] } }
      : {}),
    ...(node.content ? { content: node.content.map(editorFolds) } : {}),
  };
}

function editorDoc(editor: Editor, parsed: ParseResult): ProseMirrorNode {
  return editor.schema.nodeFromJSON(editorFolds(parsed.doc.toJSON() as JSONContent));
}

// Replaces only the top-level blocks that differ, so the caret and the scroll position stay.
function replaceChangedBlocks(editor: Editor, next: ProseMirrorNode) {
  const doc = editor.state.doc;
  const shorter = Math.min(doc.childCount, next.childCount);
  let head = 0;
  let from = 0;
  while (head < shorter && doc.child(head).eq(next.child(head))) from += doc.child(head++).nodeSize;
  let tail = 0;
  let to = doc.content.size;
  while (
    tail < shorter - head &&
    doc.child(doc.childCount - 1 - tail).eq(next.child(next.childCount - 1 - tail))
  ) {
    to -= doc.child(doc.childCount - 1 - tail++).nodeSize;
  }
  const blocks: ProseMirrorNode[] = [];
  for (let i = head; i < next.childCount - tail; i++) blocks.push(next.child(i));
  if (from === to && blocks.length === 0) return;
  const tr = editor.state.tr.setMeta(EXTERNAL, true).setMeta("addToHistory", false);
  editor.view.dispatch(blocks.length ? tr.replaceWith(from, to, blocks) : tr.delete(from, to));
}

type Open = {
  docId: string;
  // What the next save splices into: only the blocks that changed since are written again.
  parsed: ParseResult;
  // Bodies this page loaded or reported lately. The app's live query hands each save back, possibly
  // after a newer one went out; taking it would undo what was typed since.
  ours: string[];
  dirty: boolean;
};

export type DocumentSession = {
  docId: () => string | null;
  open: (docId: string, markdown: string) => void;
  setContent: (docId: string, markdown: string) => void;
  // Reports unsaved edits now.
  flush: () => void;
};

export function createDocumentSession(
  editor: Editor,
  post: (message: ToNativeMessage) => void,
): DocumentSession {
  let current: Open | null = null;
  // Documents left with edits that could not be saved: reopening one brings them back, still
  // unsaved, instead of the body the app has.
  const unsaved = new Map<string, Open & { content: JSONContent }>();
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    if (!current?.dirty) return;
    const { docId, parsed } = current;
    let saved: SaveResult;
    try {
      saved = save({ original: parsed, doc: editor.getJSON() as { type: string } });
    } catch (error) {
      // Still unsaved: the next flush tries again.
      post({ type: "error", message: `Could not save: ${messageOf(error)}` });
      return;
    }
    current.dirty = false;
    if (saved.source === parsed.source) return;
    current.parsed = saved.parse;
    current.ours = [...current.ours.slice(-9), saved.source];
    post({ type: "change", docId, markdown: saved.source, revision: ++revision });
  };

  editor.on("update", ({ transaction }) => {
    if (!current || !transaction.docChanged || transaction.getMeta(EXTERNAL)) return;
    current.dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY);
  });
  editor.on("blur", flush);

  return {
    docId: () => current?.docId ?? null,
    flush,
    open(docId, markdown) {
      flush();
      if (current?.dirty) unsaved.set(current.docId, { ...current, content: editor.getJSON() });
      const kept = unsaved.get(docId);
      unsaved.delete(docId);
      const parsed = kept?.parsed ?? parse(markdown);
      // A new state rather than a transaction: undo must not bring the previous document back.
      const state = EditorState.create({
        doc: kept ? editor.schema.nodeFromJSON(kept.content) : editorDoc(editor, parsed),
        plugins: editor.state.plugins,
      });
      current = kept
        ? { docId, parsed, ours: kept.ours, dirty: true }
        : { docId, parsed, ours: [markdown], dirty: false };
      editor.view.updateState(state);
      if (kept) {
        clearTimeout(timer);
        timer = setTimeout(flush, SAVE_DELAY);
      }
    },
    setContent(docId, markdown) {
      if (current?.docId !== docId || current.dirty || editor.view.composing) return;
      if (current.ours.includes(markdown)) return;
      const parsed = parse(markdown);
      current.parsed = parsed;
      current.ours = [markdown];
      replaceChangedBlocks(editor, editorDoc(editor, parsed));
    },
  };
}
