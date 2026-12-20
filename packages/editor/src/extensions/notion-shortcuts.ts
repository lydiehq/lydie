// Notion's editor shortcuts (notion.com/help/keyboard-shortcuts), mapped onto the Markdown schema.
// No new nodes or attributes: a Notion toggle is a callout of kind "toggle" (toggle.ts), a page
// block a wiki link.
import { Extension, getTextBetween, getTextSerializersFromSchema } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

import { BlockSelection } from "./block-selection";
import { plumeCommand } from "./plume";
import { wholeTable } from "./table-tools";
import { insertSubPageLink, linkContent, trackPosition } from "./wiki-link-suggestion";
import type { CreateSubPage } from "./wiki-link-suggestion";

export type NotionShortcutsOptions = {
  // Mod-Alt-9 (turn the line into a page), the `+` menu's "new page" and `insertSubPage` need it.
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

function textOf(editor: Editor, node: ProseMirrorNode) {
  return getTextBetween(
    node,
    { from: 0, to: node.content.size },
    { textSerializers: getTextSerializersFromSchema(editor.schema) },
  );
}

// Mod-Alt-9: the caret's paragraph or heading becomes a link to a new sub-page with its text as the
// title (Notion's "turn into page"). The link replaces the text the title was taken from; text
// typed before or after it while the page is created stays.
async function turnIntoPage(editor: Editor, createSubPage: CreateSubPage) {
  const { $from } = editor.state.selection;
  const block = $from.parent;
  const start = $from.before();
  if (pendingPageAt(editor, start)) return;
  const tracked = trackPosition(editor, start);
  const textFrom = trackPosition(editor, start + 1);
  const textTo = trackPosition(editor, start + 1 + block.content.size, -1);
  const pending = pendingPages.get(editor) ?? new Set();
  pendingPages.set(editor, pending);
  pending.add(tracked);
  try {
    const created = await createSubPage(textOf(editor, block).trim());
    const at = tracked.get();
    if (!created || at === null || editor.isDestroyed) return;
    const current = editor.state.doc.nodeAt(at);
    if (!current?.isTextblock) return;
    const contentStart = at + 1;
    const contentEnd = contentStart + current.content.size;
    const inside = (pos: number | null) =>
      pos !== null && pos >= contentStart && pos <= contentEnd ? pos : null;
    const to = inside(textTo.get()) ?? contentStart;
    const from = Math.min(inside(textFrom.get()) ?? to, to);
    const paragraph = editor.schema.nodes.paragraph!;
    const tr = editor.state.tr.replaceWith(
      from,
      to,
      editor.schema.nodeFromJSON(linkContent(created)),
    );
    if (current.type !== paragraph) tr.setNodeMarkup(at, paragraph);
    editor.view.dispatch(tr);
  } finally {
    pending.delete(tracked);
    tracked.stop();
    textFrom.stop();
    textTo.stop();
  }
}

// Blocks whose page is being created, so a second Mod-Alt-9 on one makes no second page.
const pendingPages = new WeakMap<Editor, Set<{ get: () => number | null }>>();

function pendingPageAt(editor: Editor, start: number) {
  for (const tracked of pendingPages.get(editor) ?? []) if (tracked.get() === start) return true;
  return false;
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

      insertSubPage:
        (title) =>
        ({ state, editor, dispatch }) => {
          const createSubPage = this.options.createSubPage;
          if (!createSubPage || !canTurnIntoPage(state)) return false;
          if (dispatch) {
            void insertSubPageLink(editor, createSubPage, title, state.selection.from).catch(
              () => {},
            );
          }
          return true;
        },
    };
  },

  // Notion's other keys (block types by digit, Mod-Enter, Mod-d, Mod-Shift-Arrow, Mod-Alt-t,
  // Mod-a) are Plume's preset's (plume.ts, PlumeNotionKeys).
  addKeyboardShortcuts() {
    const editor = this.editor;
    const createSubPage = this.options.createSubPage;
    return {
      "Mod-Alt-9": () => {
        if (!createSubPage || !canTurnIntoPage(editor.state)) return false;
        // The host reports a page it could not create.
        void turnIntoPage(editor, createSubPage).catch(() => {});
        return true;
      },
    };
  },
});

// Notion's Escape: selects the top-level block the caret is in. Below every other extension, so
// menus and popovers that close on Escape get it first.
export const EscapeSelectsBlock = Extension.create({
  name: "escapeSelectsBlock",
  priority: 10,

  addKeyboardShortcuts() {
    return {
      Escape: ({ editor }) => {
        const { selection } = editor.state;
        // Already a top-level block (or everything) selected: let the host have it.
        if (selection.$from.depth === 0 || selection instanceof BlockSelection) return false;
        if (wholeTable(selection) && selection.$anchorCell.depth === 2) return false;
        const pos = selection.$from.before(1);
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
        );
        return true;
      },
    };
  },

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
