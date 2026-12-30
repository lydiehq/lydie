import { redo, undo, ySyncPlugin, yUndoPlugin } from "@tiptap/y-tiptap";
import type { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import type { Plugin, PluginView, Transaction } from "prosemirror-state";
import type * as Y from "yjs";

// The web editor's real Yjs plugins (y-tiptap's sync and undo plugins) driven without a DOM: an
// object with the parts of an EditorView those plugins use, which calls their plugin views after
// each dispatch as EditorView.updateState does.
export class HeadlessEditor {
  state: EditorState;
  readonly isDestroyed = false;
  private views: PluginView[] = [];

  constructor(schema: Schema, fragment: Y.XmlFragment) {
    this.state = EditorState.create({ schema, plugins: [ySyncPlugin(fragment), yUndoPlugin()] });
    for (const plugin of this.state.plugins as Plugin[]) {
      const view = plugin.spec.view?.(this as never);
      if (view) this.views.push(view);
    }
  }

  hasFocus() {
    return false;
  }

  dispatch = (tr: Transaction) => {
    const previous = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this as never, previous);
  };

  undo() {
    return undo(this.state);
  }

  redo() {
    return redo(this.state);
  }

  destroy() {
    for (const view of this.views) view.destroy?.();
  }
}
