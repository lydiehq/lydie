// y-tiptap's own tests, with what the editor adds to its plugins.
import { onTheWeb } from "@lydie/plume-yjs/testing/y-tiptap/not-applicable";
import { schema as standard } from "@lydie/plume-yjs/testing/y-tiptap/test-schema";
import { upstreamSuite } from "@lydie/plume-yjs/testing/y-tiptap/upstream";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { yCursorPlugin, ySyncPlugin, yUndoPlugin } from "@tiptap/y-tiptap";

import { keepingContent, tellingFit } from "./shared-content";

upstreamSuite(
  (document, schema = standard, withUndo, awareness) =>
    new EditorView(null, {
      state: EditorState.create({
        schema,
        plugins: [
          keepingContent(),
          ySyncPlugin(document.getXmlFragment("prosemirror"), { onInvalidContent() {} }),
          ...(withUndo ? [yUndoPlugin()] : []),
          ...(awareness ? [yCursorPlugin(awareness)] : []),
          tellingFit(undefined),
        ],
      }),
    }),
  onTheWeb,
);
