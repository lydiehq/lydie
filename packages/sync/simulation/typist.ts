// The page's editor without a window, with the binding to the shared page that each app has. Every change is a
// transaction, as from a keyboard.
import { keepingContent, tellingFit } from "@lydie/editor/shared-content";
import { standardPreset, standardSchema } from "@lydie/plume";
import { collaborate } from "@lydie/plume-yjs";
import { ySyncPlugin, ySyncPluginKey, yUndoPlugin } from "@tiptap/y-tiptap";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import type { Plugin, PluginView, Transaction } from "prosemirror-state";
import type * as Y from "yjs";

// `released`: the web editor of the versions before this one, which people go on using beside it.
export type EditorKind = "web" | "phone" | "released";

type Editor = {
  readonly state: EditorState;
  // Whether it shows all the page holds. Nobody writes in it while it does not.
  readonly fits: boolean;
  dispatch(tr: Transaction): void;
  destroy(): void;
};

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*", toDOM: () => ["p", 0] },
    text: {},
  },
});

class WebEditor implements Editor {
  state: EditorState;
  readonly isDestroyed = false;
  private readonly views: PluginView[] = [];

  constructor(plugins: Plugin[]) {
    this.state = EditorState.create({ schema, plugins });
    for (const plugin of this.state.plugins) {
      const view = plugin.spec.view?.(this as never);
      if (view) this.views.push(view);
    }
  }
  get fits(): boolean {
    return !ySyncPluginKey.getState(this.state)?.binding?.invalidContentError;
  }
  hasFocus = () => false;
  dispatch = (tr: Transaction) => {
    const before = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this as never, before);
  };
  destroy() {
    for (const view of this.views) view.destroy?.();
  }
}

const PHONE = {
  ...standardPreset(standardSchema, { mac: true }),
  schema: standardSchema,
  mac: true,
};

function openEditor(kind: EditorKind, page: Y.XmlFragment): Editor {
  if (kind === "released") return new WebEditor([ySyncPlugin(page)]);
  if (kind === "web")
    // In this order (`Collaboration` of @lydie/editor).
    return new WebEditor([
      keepingContent(),
      ySyncPlugin(page, { onInvalidContent() {} }),
      yUndoPlugin(),
      tellingFit(undefined),
    ]);
  let fits = true;
  const { session, binding } = collaborate(PHONE, page, { onFit: (fit) => void (fits = fit.fits) });
  session.snapshot();
  return {
    get state() {
      return session.state;
    },
    get fits() {
      return fits;
    },
    dispatch: (tr) => void session.transact(tr),
    destroy: () => binding.destroy(),
  };
}

export class Typist {
  private readonly editor: Editor;

  constructor(ydoc: Y.Doc, kind: EditorKind) {
    this.editor = openEditor(kind, ydoc.getXmlFragment("default"));
  }
  get fits(): boolean {
    return this.editor.fits;
  }
  // `at`: from 0 to 1, how far down the page.
  type(text: string, at: number, onNewLine: boolean) {
    const { doc, tr, schema } = this.editor.state;
    const index = Math.min(doc.childCount - 1, Math.floor(at * doc.childCount));
    let end = 0;
    for (let i = 0; i <= index; i++) end += doc.child(i).nodeSize;
    this.editor.dispatch(
      onNewLine
        ? tr.insert(end, schema.node("paragraph", null, schema.text(text)))
        : tr.insertText(text, end - 1),
    );
  }
  remove(text: string): boolean {
    const { doc, tr } = this.editor.state;
    let from = -1;
    doc.descendants((node, pos) => {
      const at = node.isText ? node.text!.indexOf(text) : -1;
      if (from < 0 && at >= 0) from = pos + at;
    });
    if (from < 0) return false;
    this.editor.dispatch(tr.delete(from, from + text.length));
    return true;
  }
  destroy() {
    this.editor.destroy();
  }
}
