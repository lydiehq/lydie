import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { Selection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";

const SETTLING_MS = 100;

// While cells are selected with the mouse, prosemirror-tables keeps the browser's own selection out. On a busy page
// WebKit tells of that only after the release, and the cells became a caret or a few letters of the last one.
export const CellDrag = Extension.create({
  name: "cellDrag",
  addProseMirrorPlugins() {
    let isSettling = false;
    let atPress: Selection | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = () => {
      isSettling = false;
      clearTimeout(timer);
    };
    return [
      new Plugin({
        props: {
          createSelectionBetween: ({ state: { selection } }) =>
            isSettling && selection instanceof CellSelection ? selection : null,
          handleDOMEvents: {
            mousedown({ state }) {
              settled();
              atPress = state.selection;
            },
            keydown: settled,
          },
        },
        view(view) {
          const { ownerDocument } = view.dom;
          const released = () => {
            const { selection } = view.state;
            const isDrag = atPress && selection instanceof CellSelection && !selection.eq(atPress);
            atPress = null;
            if (!isDrag) return;
            settled();
            isSettling = true;
            timer = setTimeout(settled, SETTLING_MS);
          };
          ownerDocument.addEventListener("mouseup", released, true);
          return {
            destroy() {
              settled();
              ownerDocument.removeEventListener("mouseup", released, true);
            },
          };
        },
      }),
    ];
  },
});
