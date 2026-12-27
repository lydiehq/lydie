import { BlockSelection } from "@lydie/plume";
import { runCommand } from "@lydie/plume-web";
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { marquee } from "./marquee";

// Whole sibling blocks selected as blocks, as in Notion, are Plume's `BlockSelection`: what
// dragging an area over the page, Shift with the arrow keys on a selected block and a drag of
// several blocks by the handle make. The blocks are tinted (`.lydie-block-selected`,
// editor-content.css); the text in them is not selected.
export { BlockSelection };

// A selected block that reads as selected blocks do: not a selected image or embed, which has
// its ring.
export const blockNode = (selection: Selection): selection is NodeSelection =>
  selection instanceof NodeSelection && selection.node.isBlock && !selection.node.isAtom;

function decorate(state: EditorState) {
  const { selection, doc } = state;
  const marks: Decoration[] = [];
  if (blockNode(selection)) {
    marks.push(Decoration.node(selection.from, selection.to, { class: "lydie-block-selected" }));
  } else if (selection instanceof BlockSelection) {
    const parent = selection.$from.parent;
    for (let i = selection.$from.index(), pos = selection.from; pos < selection.to; i++) {
      const size = parent.child(i).nodeSize;
      marks.push(Decoration.node(pos, pos + size, { class: "lydie-block-selected" }));
      pos += size;
    }
  }
  return marks.length ? DecorationSet.create(doc, marks) : DecorationSet.empty;
}

const blockSelectKey = new PluginKey<DecorationSet>("blockSelect");

export const BlockSelect = Extension.create({
  name: "blockSelect",
  // Its keys are the preset's (PlumeSelectedBlockKeys).
  priority: 120,

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: blockSelectKey,
        state: {
          init: (_config, state) => decorate(state),
          apply: (tr, set, _old, state) =>
            tr.selectionSet || tr.docChanged ? decorate(state) : set,
        },
        props: {
          decorations: (state) => blockSelectKey.getState(state),
          // A stray key must not replace the selected blocks.
          handleTextInput: (view) => view.state.selection instanceof BlockSelection,
          handleDOMEvents: {
            mousedown: (view, event) => {
              if (event.button !== 0 || !event.shiftKey) return false;
              const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (!hit || !runCommand(view, "extendBlocks", { pos: hit.pos })) return false;
              // The browser would stretch a text selection to the click.
              event.preventDefault();
              view.focus();
              return true;
            },
          },
        },
      }),
      marquee(),
    ];
  },
});
