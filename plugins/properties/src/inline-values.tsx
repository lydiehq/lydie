// A page's own values in its text: inline code such as `= this.total` (Dataview's inline syntax,
// so the file reads the same in Obsidian) shows the value instead of the code. The code comes
// back while the caret is in it, and a click on the value puts the caret there.
import { docIdOf, useQuery } from "@lydie/plugin-api";
import type { AppApi, EditorOverlayProps, SlashCommandItem } from "@lydie/plugin-api";
import {
  inlineValueKey,
  inlineValueText,
  pageRowViewParams,
  pageValues,
  useDatabase,
  useDatabaseView,
} from "@lydie/plugin-api/databases";
import type { PageValue } from "@lydie/plugin-api/databases";
import {
  Decoration,
  DecorationSet,
  Extension,
  Plugin,
  PluginKey,
  TextSelection,
} from "@lydie/plugin-api/editor";
import type { EditorState } from "@lydie/plugin-api/editor";
import { useEffect } from "react";

export type PageData = { title: string; values: readonly PageValue[] };

type State = { page: PageData | null; decorations: DecorationSet };

const key = new PluginKey<State>("lydieInlineValues");

// What each open page has, for the `/` menu (which is given the editor, not the page).
const known = new Map<string, PageData>();

function widget(text: string, source: string) {
  return (
    view: { state: EditorState; dispatch: (tr: EditorState["tr"]) => void; focus(): void },
    getPos: () => number | undefined,
  ) => {
    const el = document.createElement("span");
    el.dataset.inlineValue = source;
    el.title = `= this.${source}`;
    el.contentEditable = "false";
    el.className = text
      ? "cursor-text underline decoration-gray-950/20 decoration-dotted underline-offset-4"
      : "cursor-text text-gray-400";
    el.textContent = text || "Empty";
    el.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      const pos = getPos();
      if (pos === undefined) return;
      event.preventDefault();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
      view.focus();
    });
    return el;
  };
}

function decorate(state: EditorState, page: PageData | null): DecorationSet {
  if (!page) return DecorationSet.empty;
  const { from: caretFrom, to: caretTo } = state.selection;
  const out: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (!node.marks.some((mark) => mark.type.name === "code")) return;
    const source = inlineValueKey(node.text ?? "");
    if (source === null) return;
    const text = inlineValueText(source, page.title, page.values);
    if (text === null) return;
    const to = pos + node.nodeSize;
    if (caretFrom >= pos && caretTo <= to) return;
    out.push(Decoration.inline(pos, to, { "data-inline-value-source": "" }));
    out.push(Decoration.widget(pos, widget(text, source), { side: -1, key: `${source}:${text}` }));
  });
  return DecorationSet.create(state.doc, out);
}

export const InlineValues = Extension.create({
  name: "lydieInlineValues",
  addProseMirrorPlugins() {
    return [
      new Plugin<State>({
        key,
        state: {
          init: () => ({ page: null, decorations: DecorationSet.empty }),
          apply(tr, previous, _old, next) {
            const page = (tr.getMeta(key) as PageData | undefined) ?? previous.page;
            if (page === previous.page && !tr.docChanged && !tr.selectionSet) return previous;
            return { page, decorations: decorate(next, page) };
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.decorations,
        },
      }),
    ];
  },
});

// Mounted beside each editor: reads the page's values (the same live queries as the properties
// under its title) and hands them to the editor.
export function InlineValuesOverlay({ editor, docId }: EditorOverlayProps) {
  const doc = useQuery("doc.get", { id: docId }).data[0]?.document;
  const parent = useDatabase(doc?.parentId ?? null);
  const row =
    useDatabaseView(doc && parent.definition ? pageRowViewParams(parent.definition, doc) : null)
      .rows[0] ?? null;
  const ready = doc !== undefined && !(doc.parentId && parent.isLoading);
  const values = ready ? pageValues(doc.properties, row ? parent.definition : null, row) : null;
  const title = doc?.title ?? "";
  const signature = values ? JSON.stringify([title, values]) : null;
  useEffect(() => {
    if (signature === null || editor.isDestroyed) return;
    const [pageTitle, pageData] = JSON.parse(signature) as [string, PageValue[]];
    const page: PageData = { title: pageTitle, values: pageData };
    known.set(docId, page);
    editor.view.dispatch(editor.state.tr.setMeta(key, page).setMeta("addToHistory", false));
    return () => {
      known.delete(docId);
    };
  }, [editor, docId, signature]);
  return null;
}

// "/" then a property's name writes its value into the text.
export function valueSlashItems(app: Pick<AppApi, "activeTab">): SlashCommandItem[] {
  const docId = docIdOf(app.activeTab()?.path);
  const page = docId ? known.get(docId) : undefined;
  if (!page) return [];
  return page.values.map((value) => ({
    id: `properties.value:${value.id}`,
    title: `Value of ${value.name}`,
    description: value.text || "Empty",
    keywords: ["property", "value", "field", value.key],
    group: "This page",
    run(editor) {
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "text", text: `= this.${value.key}`, marks: [{ type: "code" }] },
          { type: "text", text: " " },
        ])
        .run();
    },
  }));
}
