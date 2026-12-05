// A page's whole body edited in place, inside an embed of it in another page (a synced block).
// Hosted, it binds the page's collaborative document, so every copy on screen (and the page itself,
// open elsewhere) changes as one; elsewhere it saves with `doc.updateBody` and takes the page's
// changes when it has none of its own, like a second tab on the page. Never through the folder's
// file session: the file bridge keeps one per document, for the page's own editor.
import { takeEmbedFocus, useApp, useOps, useQuery, useTab } from "@lydie/plugin-api";
import type {
  DocWithBody,
  EmbeddedBodyProps,
  JSONContent,
  ParsedDocument,
} from "@lydie/plugin-api";
import { focusEmbedded, LydieEditor } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";
import { useCollabDocument } from "@lydie/plugin-api/hosted";
import type { CollabBinding } from "@lydie/plugin-api/hosted";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useSharedEditorProps } from "./editor-props.tsx";

const SAVE_DELAY = 400;

export function EmbeddedBody({ docId, fallback, readOnly = false, onEditor }: EmbeddedBodyProps) {
  const { data } = useQuery("doc.get", { id: docId, includeBody: true });
  const entry = data[0];
  const collab = useCollabDocument(docId);
  if (!entry || entry.document.deletedAt || collab === "loading" || collab?.unavailable) {
    return <>{fallback}</>;
  }
  return (
    <EmbeddedEditor
      key={docId}
      entry={entry}
      binding={collab}
      readOnly={readOnly}
      {...(onEditor ? { onEditor } : {})}
    />
  );
}

function EmbeddedEditor({
  entry,
  binding,
  readOnly,
  onEditor,
}: {
  entry: DocWithBody;
  binding: CollabBinding | null;
  readOnly: boolean;
  onEditor?: (editor: Editor | null) => void;
}) {
  const app = useApp();
  const ops = useOps();
  const tabId = useTab()?.id ?? null;
  const id = entry.document.id;
  const markdown = entry.body?.markdown ?? "";
  const editorRef = useRef<Editor | null>(null);
  const shared = useSharedEditorProps({ id, tabId, editorRef, Body: EmbeddedBody });

  const [initial] = useState(() => app.editor.fromMarkdown(markdown));
  const parsed = useRef<ParsedDocument>(initial);
  const [content, setContent] = useState<JSONContent>(initial.content);
  const lastSaved = useRef(markdown);
  // Bodies saved from here: the live query echoes them, and an echo is not someone else's change.
  const ours = useRef<string[]>([markdown]);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const editor = editorRef.current;
    if (binding || !editor || editor.isDestroyed || !dirty.current) return;
    dirty.current = false;
    const next = app.editor.toMarkdown(parsed.current, editor.getJSON());
    if (next === lastSaved.current) return;
    lastSaved.current = next;
    parsed.current = app.editor.fromMarkdown(next);
    ours.current = [...ours.current.slice(-9), next];
    void ops.doc.updateBody({ id, markdown: next }, { history: false }).catch((error: unknown) => {
      app.notify({ title: "Could not save", description: (error as Error).message, kind: "error" });
    });
  };
  const saveRef = useRef(save);
  const onEditorRef = useRef(onEditor);
  useLayoutEffect(() => {
    saveRef.current = save;
    onEditorRef.current = onEditor;
  });

  // Another copy, the page itself or an agent changed it: taken when nothing here is unsaved.
  useEffect(() => {
    if (binding || markdown === lastSaved.current || dirty.current) return;
    if (ours.current.includes(markdown)) return;
    lastSaved.current = markdown;
    ours.current = [markdown];
    parsed.current = app.editor.fromMarkdown(markdown);
    setContent(parsed.current.content);
  }, [markdown, app, binding]);

  useEffect(
    () => () => {
      saveRef.current();
      onEditorRef.current?.(null);
    },
    [],
  );

  const onCreate = (editor: Editor) => {
    editorRef.current = editor;
    onEditorRef.current?.(editor);
    editor.on("update", ({ transaction }) => {
      if (!transaction.docChanged) return;
      dirty.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => saveRef.current(), SAVE_DELAY);
    });
    editor.on("blur", () => saveRef.current());
    const where = takeEmbedFocus(id);
    if (where && editor.isEditable) focusEmbedded(editor, where);
  };

  return (
    // The page it edits, for what acts on "the editor's page" (`docIdOfEditor`: uploads, the `/`
    // menu's synced block).
    <div data-doc-id={id} data-embedded-body="" className="flex flex-col">
      <LydieEditor
        aria-label={entry.document.title || "Untitled"}
        content={content}
        // No carets: the page's own editor, open in another tab, shares the session's awareness.
        collab={
          binding ? { ydoc: binding.session.ydoc as never, readOnly: binding.readOnly } : undefined
        }
        editable={!readOnly}
        onCreate={onCreate}
        placeholder="Write something, or press / for commands"
        {...shared}
        extensions={app.editor.extensions()}
      />
    </div>
  );
}
