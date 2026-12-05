// A heading pasted or dropped into the line of a toggle, list item, to-do or quote goes in as its
// text, as in Notion: the block keeps its kind. ProseMirror would replace an empty line with the
// heading, which turns a toggle into a toggle heading and a list item into a heading.
import { Extension } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import { isToggle } from "./turn-into";

const LINE_OF = new Set(["listItem", "taskItem", "blockquote"]);

function inLine($pos: ResolvedPos): boolean {
  if ($pos.parent.type.name !== "paragraph" || $pos.depth < 2) return false;
  const wrapper = $pos.node($pos.depth - 1);
  if ($pos.index($pos.depth - 1) !== 0) return false;
  return LINE_OF.has(wrapper.type.name) || isToggle(wrapper);
}

export const PasteIntoLine = Extension.create({
  name: "pasteIntoLine",

  addProseMirrorPlugins() {
    // transformPasted sees the selection, not the drop point, so a drop records where it lands.
    let dropAt: number | null = null;
    return [
      new Plugin({
        key: new PluginKey("pasteIntoLine"),
        view: () => ({
          update: () => {
            dropAt = null;
          },
        }),
        props: {
          handleDOMEvents: {
            drop(view, event) {
              dropAt = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
              return false;
            },
            paste() {
              dropAt = null;
              return false;
            },
          },
          transformPasted(slice, view) {
            const at = dropAt;
            dropAt = null;
            const heading = slice.content.childCount === 1 ? slice.content.firstChild : null;
            if (heading?.type.name !== "heading") return slice;
            const { state } = view;
            const $at = at === null ? state.selection.$from : state.doc.resolve(at);
            if (!inLine($at)) return slice;
            if (at === null && !state.selection.$to.sameParent($at)) return slice;
            const line = state.schema.nodes.paragraph!.create(null, heading.content);
            return new Slice(Fragment.from(line), 1, 1);
          },
        },
      }),
    ];
  },
});
