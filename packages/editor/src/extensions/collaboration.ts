// TipTap's Yjs binding and remote carets, in a chunk of their own: only collaborative documents
// (hosted mode) need them, so local windows never load Yjs. `loadCollaboration()` first; the
// React editor waits for it before it builds an editor over a Y.Doc.
import { Collaboration as TiptapCollaboration } from "@tiptap/extension-collaboration";
import type { CollaborationOptions } from "@tiptap/extension-collaboration";
import { Plugin } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import { keepingContent, tellingFit } from "./shared-content";
import type { Fit } from "./shared-content";

export { CollaborationCaret } from "@tiptap/extension-collaboration-caret";

// y-tiptap never writes an empty page before it has seen an update with content, and the content it
// opened with is not one. A fragment without children still means that nothing has arrived.
const writeEmptied = () =>
  new Plugin({
    view: () => ({
      update({ state }, previous) {
        const sync = ySyncPluginKey.getState(state);
        if (!sync || sync.isChangeOrigin || sync.type.length === 0) return;
        if (state.doc.eq(previous.doc)) return;
        const empty = state.doc.type.createAndFill();
        if (!empty || !state.doc.eq(empty)) return;
        sync.binding.mux(() => {
          sync.doc.transact((tr) => {
            tr.meta.set("addToHistory", sync.addToHistory);
            sync.binding._prosemirrorChanged(state.doc);
          }, ySyncPluginKey);
        });
      },
    }),
  });

type Options = CollaborationOptions & { onFit?: (fit: Fit) => void };

export const Collaboration = TiptapCollaboration.extend<Options>({
  addOptions() {
    // y-tiptap deletes content that does not fit the schema, for everyone, unless it has this.
    return { ...this.parent!(), ySyncOptions: { onInvalidContent() {} } };
  },
  addProseMirrorPlugins() {
    return [
      keepingContent(),
      ...(this.parent?.() ?? []),
      writeEmptied(),
      tellingFit(this.options.onFit),
    ];
  },
});
