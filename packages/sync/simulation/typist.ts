// The page's editor without a window: ProseMirror with the web editor's own Yjs binding. Every change is
// a transaction, as from a keyboard.
import { ySyncPlugin } from "@tiptap/y-tiptap";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import type { PluginView, Transaction } from "prosemirror-state";
import type * as Y from "yjs";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*", toDOM: () => ["p", 0] },
    text: {},
  },
});

export class Typist {
  state: EditorState;
  readonly isDestroyed = false;
  private readonly views: PluginView[] = [];

  constructor(ydoc: Y.Doc) {
    this.state = EditorState.create({
      schema,
      plugins: [ySyncPlugin(ydoc.getXmlFragment("default"))],
    });
    for (const plugin of this.state.plugins) {
      const view = plugin.spec.view?.(this as never);
      if (view) this.views.push(view);
    }
  }
  hasFocus = () => false;
  dispatch = (tr: Transaction) => {
    const before = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this as never, before);
  };

  get text(): string {
    return this.state.doc.textBetween(0, this.state.doc.content.size, "\n");
  }
  // `at`: from 0 to 1, how far down the page.
  type(text: string, at: number, onNewLine: boolean) {
    const { doc, tr } = this.state;
    const index = Math.min(doc.childCount - 1, Math.floor(at * doc.childCount));
    let end = 0;
    for (let i = 0; i <= index; i++) end += doc.child(i).nodeSize;
    if (onNewLine) this.dispatch(tr.insert(end, schema.node("paragraph", null, schema.text(text))));
    else this.dispatch(tr.insertText(text, end - 1));
  }
  remove(text: string): boolean {
    let from = -1;
    this.state.doc.descendants((node, pos) => {
      const at = node.isText ? node.text!.indexOf(text) : -1;
      if (from < 0 && at >= 0) from = pos + at;
    });
    if (from < 0) return false;
    this.dispatch(this.state.tr.delete(from, from + text.length));
    return true;
  }
  destroy() {
    for (const view of this.views) view.destroy?.();
  }
}
