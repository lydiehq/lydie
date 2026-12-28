import { copiesOf } from "@lydie/plume";
import { Extension } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";

// What is dragged is the page's own nodes: with Alt they stay where they were too, and the Yjs binding would
// take one for the other (Plume's `copyOf`).
export const SeparateCopies = Extension.create({
  name: "separateCopies",
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        transformPasted: (slice) =>
          new Slice(copiesOf(slice.content), slice.openStart, slice.openEnd),
      },
    }),
  ],
});
