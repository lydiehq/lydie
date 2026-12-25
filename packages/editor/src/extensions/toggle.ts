// Notion's toggles on the Markdown schema: a callout of kind "toggle" whose first block is its
// line (`> [!toggle]-` in Markdown; a heading there makes a toggle heading). This adds the commands
// `turnInto` and `setFold`. Enter, Backspace, Delete, Tab and the arrows around toggles, and
// keeping the caret out of a closed toggle's hidden blocks, are Plume's preset's (plume.ts).
import { Extension } from "@tiptap/core";

import { plumeCommand } from "./plume";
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
});
