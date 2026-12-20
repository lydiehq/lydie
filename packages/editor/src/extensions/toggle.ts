// Notion's toggles on the Markdown schema: a callout of kind "toggle" whose first block is its
// line (`> [!toggle]-` in Markdown; a heading there makes a toggle heading). This adds `turnInto`,
// the arrow keys past a closed toggle, and keeps the caret out of its hidden blocks. Enter,
// Backspace, Delete and Tab around toggles are Plume's preset's (plume.ts).
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

import type { CalloutAttrs } from "./callout";
import { canTurnRangeInto, isToggle, turnInto, turnIntoTargets } from "./turn-into";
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

// The outermost closed toggle whose hidden blocks hold `$pos`.
function hiddenIn($pos: ResolvedPos): { node: ProseMirrorNode; pos: number } | null {
  for (let depth = 1; depth < $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (isToggle(node) && closed(node) && $pos.index(depth) > 0) {
      return { node, pos: $pos.before(depth) };
    }
  }
  return null;
}

// The end of a toggle's line.
function lineEnd(doc: ProseMirrorNode, togglePos: number): number {
  const $inside = doc.resolve(togglePos + 1);
  const found = TextSelection.findFrom($inside, 1, true);
  return found ? found.$from.end() : togglePos + 1;
}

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
      turnInto:
        (type, range) =>
        ({ state, tr, dispatch }) => {
          const target = range ?? turnIntoTargets(state);
          if (!target) return false;
          if (!dispatch) return canTurnRangeInto(tr.doc, target, type);
          return turnInto(tr, target, type);
        },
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

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("toggleCaret"),
        // A caret that lands in a closed toggle's hidden blocks (arrowing up into it, closing the
        // toggle it is in) goes to the end of the toggle's line.
        appendTransaction(transactions, _old, state) {
          if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
          if (transactions.some((tr) => tr.getMeta("y-sync$"))) return null;
          const { selection } = state;
          if (!(selection instanceof TextSelection) || !selection.empty) return null;
          const hidden = hiddenIn(selection.$from);
          if (!hidden) return null;
          return state.tr.setSelection(
            TextSelection.create(state.doc, lineEnd(state.doc, hidden.pos)),
          );
        },
      }),
    ];
  },
});
