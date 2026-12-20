// Notion's toggles on the Markdown schema: a callout of kind "toggle" whose first block is its
// line (`> [!toggle]-` in Markdown; a heading there makes a toggle heading). This adds the commands
// `turnInto` and `setFold` and the arrow keys past a closed toggle. Enter, Backspace, Delete and
// Tab around toggles, and keeping the caret out of a closed toggle's hidden blocks, are Plume's
// preset's (plume.ts).
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

import type { CalloutAttrs } from "./callout";
import { plumeCommand } from "./plume";
import { isToggle } from "./turn-into";
import type { TurnIntoType } from "./turn-into";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    toggle: {
      // Turns the block(s) at the selection, or the blocks between `range`'s positions, into `type`.
      turnInto: (type: TurnIntoType, range?: { from: number; to: number }) => ReturnType;
      // Opens or closes the toggle (or foldable callout) at `pos`.
      setFold: (pos: number, fold: "open" | "closed") => ReturnType;
    };
  }
}

// The toggle whose line holds the caret: its depth and position.
function toggleOfLine($pos: ResolvedPos): { node: ProseMirrorNode; pos: number } | null {
  if (!$pos.parent.isTextblock || $pos.depth < 2) return null;
  const depth = $pos.depth - 1;
  const node = $pos.node(depth);
  if (!isToggle(node) || $pos.index(depth) !== 0) return null;
  return { node, pos: $pos.before(depth) };
}

const closed = (node: ProseMirrorNode) => (node.attrs as CalloutAttrs).fold === "closed";

// The caret past a toggle (into what follows it), or null when nothing does.
function after(state: EditorState, toggle: { node: ProseMirrorNode; pos: number }) {
  const end = toggle.pos + toggle.node.nodeSize;
  if (end >= state.doc.content.size) return null;
  return Selection.findFrom(state.doc.resolve(end), 1, true);
}

export const Toggle = Extension.create({
  name: "toggle",
  // Above the list and core keymaps, as the Notion shortcuts.
  priority: 110,

  addCommands() {
    return {
      turnInto: (type, range) => plumeCommand("turnInto", { type, range }),
      setFold:
        (pos, fold) =>
        ({ state, tr, dispatch }) => {
          const node = state.doc.nodeAt(pos);
          if (node?.type.name !== "callout") return false;
          if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, fold });
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    // Past a closed toggle rather than into its hidden blocks.
    const skip = (vertical: boolean) => () => {
      const { state, view } = this.editor;
      const { selection } = state;
      if (!selection.empty) return false;
      const toggle = toggleOfLine(selection.$from);
      if (!toggle || !closed(toggle.node)) return false;
      if (vertical ? !view.endOfTextblock("down") : selection.$from.pos !== selection.$from.end()) {
        return false;
      }
      const next = after(state, toggle);
      // Nothing after it: stay on the line.
      view.dispatch(next ? state.tr.setSelection(next).scrollIntoView() : state.tr);
      return true;
    };
    return {
      ArrowDown: skip(true),
      ArrowRight: skip(false),
    };
  },
});
