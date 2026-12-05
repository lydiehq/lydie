// Vim in the editor: the keys it takes, the block cursor, and its state per editor.
import { Decoration, DecorationSet, Extension, Plugin } from "@lydie/plugin-api/editor";
import type { AnyExtension, Editor, EditorState } from "@lydie/plugin-api/editor";

import { createLayout } from "./layout.ts";
import { isChar } from "./lines.ts";
import { adoptClipboard, applyVim, cursorCell, INITIAL, modeOf, Vim, vimKey } from "./vim.ts";
import type { KeyPress, Layout, Shared, VimHost } from "./vim.ts";

export type VimOptions = {
  shared: Shared;
  run: VimHost["run"];
  config: VimHost["config"];
};

const NAMED = new Set(["Escape", "Enter", "Backspace", "Delete", "Tab"]);

// What a keydown is to Vim; null for what it never takes (Cmd shortcuts, arrows, a key that
// only composes a character).
export function pressOf(event: KeyboardEvent): KeyPress | null {
  if (event.metaKey || event.isComposing) return null;
  const { key } = event;
  const single = isChar(key);
  if (event.ctrlKey && !event.altKey) return single ? { key: key.toLowerCase(), ctrl: true } : null;
  if (single) {
    // Option on a Mac and AltGr elsewhere type characters Vim uses ({ } [ ] $ on many
    // layouts); Alt with anything else is somebody's shortcut.
    if (event.altKey && !event.ctrlKey && !/^[!-~]$/.test(key)) return null;
    return { key };
  }
  if (!NAMED.has(key) || event.altKey || (event.shiftKey && key === "Tab")) return null;
  return { key };
}

// Typing and deleting as the browser reports them, which normal mode does not do.
const TYPING =
  /^(insert(Text|ReplacementText|LineBreak|Paragraph)|delete(Content|Word|SoftLine|HardLine))/;

const CURSOR =
  "rounded-[1px] outline outline-1 -outline-offset-1 outline-gray-900/30 in-[.ProseMirror-focused]:bg-gray-900/30 in-[.ProseMirror-focused]:outline-transparent";

function cursorDecorations(state: EditorState): DecorationSet {
  const cell = cursorCell(state);
  if (!cell) return DecorationSet.empty;
  if (cell.to > cell.from) {
    return DecorationSet.create(state.doc, [
      Decoration.inline(cell.from, cell.to, { class: CURSOR, "data-vim-cursor": "" }),
    ]);
  }
  // An empty line: a block of its own, taking no room.
  const widget = Decoration.widget(
    cell.from,
    () => {
      const el = document.createElement("span");
      el.className = `${CURSOR} -mr-[0.55em] inline-block h-[1.15em] w-[0.55em] align-text-bottom`;
      el.setAttribute("data-vim-cursor", "");
      return el;
    },
    { key: "vim-cursor", side: -1, ignoreSelection: true },
  );
  return DecorationSet.create(state.doc, [widget]);
}

// The clipboard's text where reading it asks at most once (Chromium). Firefox and Safari show a
// paste prompt on every read, so there `p` puts only what was yanked or copied in the page.
async function clipboardText(): Promise<string | null> {
  try {
    const name = "clipboard-read" as PermissionName;
    const { state } = await navigator.permissions.query({ name });
    return state === "denied" ? null : await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

type Storage = { vim: Vim | null };

const vimOf = (editor: Editor): Vim | null =>
  (editor.storage as unknown as Record<string, Storage | undefined>).vim?.vim ?? null;

type Commands = Record<string, ((...args: unknown[]) => boolean) | undefined>;

export function createVimExtensions(options: VimOptions): AnyExtension[] {
  const keys = Extension.create({
    name: "vim",
    // Before every other key handler: in normal mode a letter is a command, whatever else
    // would have taken it.
    priority: 1100,

    addStorage(): Storage {
      return { vim: null };
    },

    addProseMirrorPlugins() {
      const editor = this.editor;
      const commands = () => editor.commands as unknown as Commands;
      let layout: Layout | null = null;
      const host: VimHost = {
        state: () => editor.state,
        dispatch: (tr) => editor.view.dispatch(tr),
        undo: () => void commands().undo?.(),
        redo: () => void commands().redo?.(),
        indent: (dir) => {
          const name = dir > 0 ? "sinkListItem" : "liftListItem";
          if (!commands()[name]?.("listItem")) commands()[name]?.("taskItem");
        },
        run: options.run,
        get layout() {
          return (layout ??= createLayout(editor.view));
        },
        mac: isMac(),
        config: options.config,
        now: () => Date.now(),
        clipboard: {
          write: (text) => void navigator.clipboard?.writeText(text).catch(() => {}),
        },
      };
      const readClipboard = () => {
        if (options.config().clipboard) void clipboardText().then((text) => adopt(text));
      };
      const adopt = (text: string | null) => {
        if (text !== null) adoptClipboard(options.shared, text);
      };
      const vim = new Vim(host, options.shared);
      (this.storage as Storage).vim = vim;
      return [
        new Plugin({
          key: vimKey,
          state: {
            init: () => INITIAL,
            apply: (tr, value, _old, next) => applyVim(tr, value, next),
          },
          props: {
            handleKeyDown(_view, event) {
              const press = pressOf(event);
              return press ? vim.key(press) : false;
            },
            handleTextInput: (view) => modeOf(view.state) !== "insert",
            handleDOMEvents: {
              focus: () => {
                readClipboard();
                return false;
              },
              // Cmd+C in the page: the same text `p` would find on the clipboard.
              copy: (view) => {
                const { from, to } = view.state.selection;
                if (options.config().clipboard) adopt(view.state.doc.textBetween(from, to, "\n"));
                return false;
              },
              beforeinput(view, event) {
                if (modeOf(view.state) === "insert" || !TYPING.test(event.inputType)) return false;
                event.preventDefault();
                return true;
              },
            },
            decorations: (state) =>
              editor.isEditable ? cursorDecorations(state) : DecorationSet.empty,
            attributes: (state): Record<string, string> => {
              const mode = modeOf(state);
              // The block cursor stands in for the caret.
              return mode === "normal" && editor.isEditable
                ? { "data-vim": mode, class: "caret-transparent" }
                : { "data-vim": mode };
            },
          },
        }),
      ];
    },
  });

  // Escape out of insert mode comes after everything that closes on Escape (the `/` and `[[`
  // menus, a link's popover), and before the editor's own Escape, which selects the block.
  const escape = Extension.create({
    name: "vimEscape",
    priority: 20,
    addKeyboardShortcuts() {
      return {
        Escape: ({ editor }) => {
          const vim = vimOf(editor);
          if (!vim) return false;
          vim.escape();
          return true;
        },
      };
    },
  });

  return [keys, escape];
}
