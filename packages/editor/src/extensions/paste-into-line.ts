// A heading pasted or dropped into the line of a toggle, list item, to-do or quote goes in as its
// text, as in Notion: the block keeps its kind. ProseMirror would replace an empty line with the
// heading, which turns a toggle into a toggle heading and a list item into a heading.
import { headingAsLine } from "@lydie/plume-lydie";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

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
            const { doc, selection } = view.state;
            const line =
              at === null
                ? headingAsLine(slice, selection.$from, selection.$to)
                : headingAsLine(slice, doc.resolve(at));
            return line ?? slice;
          },
        },
      }),
    ];
  },
});
