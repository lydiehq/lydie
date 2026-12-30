// TipTap's Yjs binding and remote carets, in a chunk of their own: only collaborative documents
// (hosted mode) need them, so local windows never load Yjs. `loadCollaboration()` first; the
// React editor waits for it before it builds an editor over a Y.Doc.
import { Collaboration as TiptapCollaboration } from "@tiptap/extension-collaboration";
import type { CollaborationOptions } from "@tiptap/extension-collaboration";

import { keepingContent, tellingFit } from "./shared-content";
import type { Fit } from "./shared-content";

export { CollaborationCaret } from "@tiptap/extension-collaboration-caret";

type Options = CollaborationOptions & { onFit?: (fit: Fit) => void };

export const Collaboration = TiptapCollaboration.extend<Options>({
  addOptions() {
    // y-tiptap deletes content that does not fit the schema, for everyone, unless it has this.
    return { ...this.parent!(), ySyncOptions: { onInvalidContent() {} } };
  },
  addProseMirrorPlugins() {
    return [keepingContent(), ...(this.parent?.() ?? []), tellingFit(this.options.onFit)];
  },
});
