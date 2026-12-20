// Notion's editor shortcuts (notion.com/help/keyboard-shortcuts), mapped onto the Markdown schema.
// No new nodes or attributes: a Notion toggle is a callout of kind "toggle" (toggle.ts), a page
// block a wiki link.
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

import { plumeCommand } from "./plume";
import type { CreateSubPage } from "./wiki-link-suggestion";

export type NotionShortcutsOptions = {
  // `insertSubPage` needs it (Mod-Alt-9 and the `+` menu's "new page" have it from the host).
  createSubPage: CreateSubPage | null;
};

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    notionShortcuts: {
      // Lifts the block out of any list and makes it a paragraph (Notion's "Text").
      turnIntoText: () => ReturnType;
      // Turns the block into a toggle, or unwraps the toggle (or foldable callout) it is in.
      toggleFoldableCallout: () => ReturnType;
      // Opens every foldable callout, or closes them all when any is open.
      toggleAllCallouts: () => ReturnType;
      duplicateBlock: () => ReturnType;
      moveBlock: (direction: "up" | "down") => ReturnType;
      // Checks a task, folds a callout or follows a wiki link at the caret (Notion's Mod-Enter).
      activateBlock: () => ReturnType;
      // Creates a sub-page titled `title` and links it at the caret (the `/` menu's "Page").
      insertSubPage: (title: string) => ReturnType;
    };
  }
}

function canTurnIntoPage(state: EditorState) {
  const { $from } = state.selection;
  return ["paragraph", "heading"].includes($from.parent.type.name);
}

export const NotionShortcuts = Extension.create<NotionShortcutsOptions>({
  name: "notionShortcuts",
  // Above TipTap's own bindings (heading's Mod-Alt-4…6, hard break's Mod-Enter, core's Mod-a).
  priority: 110,

  addOptions() {
    return { createSubPage: null };
  },

  addCommands() {
    return {
      turnIntoText: () => plumeCommand("turnIntoText"),
      toggleFoldableCallout: () => plumeCommand("toggleFoldableCallout"),
      toggleAllCallouts: () => plumeCommand("toggleAllCallouts"),

      duplicateBlock: () => plumeCommand("duplicateBlock"),
      moveBlock: (direction) => plumeCommand("moveBlock", direction),
      // Opening a wiki link reaches the host as the preset's request (plume.ts).
      activateBlock: () => plumeCommand("activateBlock"),

      // The preset asks the host for the page (plume.ts answers with the link).
      insertSubPage: (title) => (props) =>
        this.options.createSubPage !== null && canTurnIntoPage(props.state)
          ? plumeCommand("insertSubPage", title)(props)
          : false,
    };
  },
});

// Escape selects the top-level block the caret is in as a node (the preset's Escape, plume.ts).
export const EscapeSelectsBlock = Extension.create({
  name: "escapeSelectsBlock",
  priority: 10,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("escapeSelectsBlock"),
        props: {
          // Typing over a selected block (after Escape) goes to its end instead of replacing it.
          handleTextInput(view, _from, _to, text) {
            const { selection } = view.state;
            if (!(selection instanceof NodeSelection)) return false;
            const node = selection.node;
            if (!node.isBlock || node.isAtom || node.content.size === 0) return false;
            const end = TextSelection.near(view.state.doc.resolve(selection.to - 1), -1);
            if (!(end instanceof TextSelection)) return false;
            view.dispatch(view.state.tr.setSelection(end).insertText(text).scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});
