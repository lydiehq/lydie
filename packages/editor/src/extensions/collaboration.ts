// TipTap's Yjs binding and remote carets, in a chunk of their own: only collaborative documents
// (hosted mode) need them, so local windows never load Yjs. `loadCollaboration()` first; the
// React editor waits for it before it builds an editor over a Y.Doc.
import { safely } from "@lydie/plume";
import { Collaboration as TiptapCollaboration } from "@tiptap/extension-collaboration";
import type { CollaborationOptions } from "@tiptap/extension-collaboration";
import { CollaborationCaret as TiptapCaret } from "@tiptap/extension-collaboration-caret";
import { Plugin } from "@tiptap/pm/state";
import type { EditorState, Selection } from "@tiptap/pm/state";
import { yCursorPlugin, yCursorPluginKey, ySyncPluginKey } from "@tiptap/y-tiptap";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { bareAround, keepingContent, tellingFit } from "./shared-content";
import type { Fit } from "./shared-content";

// A caret in a line that is shown and not on the page is, for everyone else, before what it is shown in.
function selectionOnPage(state: EditorState): Selection {
  const sync = ySyncPluginKey.getState(state);
  const { selection } = state;
  const onPage = (pos: number) => (sync && bareAround(sync.type, state, pos)?.before) ?? pos;
  const [anchor, head] = [onPage(selection.anchor), onPage(selection.head)];
  if (anchor === selection.anchor && head === selection.head) return selection;
  // All that is asked of it.
  return { anchor, head } as Selection;
}

// As TipTap's own: what someone else says their colour is goes into a style.
const ofKnownColor = (user: Record<string, unknown>) => ({
  ...user,
  color: /^#[0-9a-f]{6}$/i.test(String(user.color)) ? user.color : "transparent",
});

type Cursor = { anchor?: unknown; head?: unknown } | null | undefined;
// Whether the page can be asked for the ends of someone's selection. An editor without the rule above tells of
// places that are none, and asking for one throws, in the middle of whatever change is being shown.
const isPlace = (cursor: Cursor, doc: Y.Doc) => {
  try {
    for (const end of [cursor?.anchor, cursor?.head])
      if (end)
        Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(end), doc);
    return true;
  } catch {
    return false;
  }
};

export const CollaborationCaret = TiptapCaret.extend({
  addProseMirrorPlugins() {
    const { options } = this;
    const own = this.parent?.() ?? [];
    const { awareness } = options.provider as { awareness: Awareness };
    return own.map((plugin) =>
      plugin.spec.key === yCursorPluginKey
        ? yCursorPlugin(awareness, {
            awarenessStateFilter: (mine, theirs, state) =>
              mine !== theirs && isPlace(state.cursor as Cursor, awareness.doc),
            cursorBuilder: (user) =>
              safely("a caret is not drawn", () => options.render(ofKnownColor(user))) ??
              document.createElement("span"),
            selectionBuilder: (user) =>
              safely("a selection is not drawn", () =>
                options.selectionRender(ofKnownColor(user)),
              ) ?? {},
            getSelection: (state) =>
              safely("the caret's place on the page", () => selectionOnPage(state)) ??
              state.selection,
          })
        : plugin,
    );
  },
});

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
