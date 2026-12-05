import type { Editor } from "@tiptap/core";

import { COLORS, getLastColor, isColorActive } from "./extensions/colors";
import type { Color, ColorChoice, ColorKind } from "./extensions/colors";
import { TURN_INTO_OPTIONS, turnIntoTargets, turnIntoTypeOf } from "./extensions/turn-into";
import type { TurnIntoType } from "./extensions/turn-into";

// Ported from v1's lib/editor/formatting-actions.ts (minus the collection block). Toolbars and menus
// render these; they hold no UI.
export type FormattingAction = {
  id: string;
  label: string;
  // Display hint such as "Mod-b"; the binding itself lives in the extension.
  shortcut?: string;
  isActive: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
};

// The kind of block the selection is in, as "Turn into" names it.
function activeKind(editor: Editor): TurnIntoType | null {
  const { state } = editor;
  const range = turnIntoTargets(state);
  if (!range) return null;
  const node = state.doc.nodeAt(range.from);
  return node ? turnIntoTypeOf(node, state.doc.resolve(range.from).parent) : null;
}

// Notion's digits (notion-shortcuts.ts), for the kinds that have one.
const SHORTCUTS: Partial<Record<TurnIntoType, string>> = {
  paragraph: "Mod-Alt-0",
  heading1: "Mod-Alt-1",
  heading2: "Mod-Alt-2",
  heading3: "Mod-Alt-3",
  taskList: "Mod-Alt-4",
  bulletList: "Mod-Alt-5",
  orderedList: "Mod-Alt-6",
  toggle: "Mod-Alt-7",
  codeBlock: "Mod-Alt-8",
};

// "Turn into" (turn-into.ts): the selection's block becomes another kind, its text and the blocks
// under it kept. H4 and H5 have no shortcut (Mod-Alt-4…6 are Notion's to-do and lists).
export const blockTypeActions: FormattingAction[] = [
  ...TURN_INTO_OPTIONS.map(({ id, label }): FormattingAction => ({
    id,
    label,
    ...(SHORTCUTS[id] ? { shortcut: SHORTCUTS[id] } : {}),
    isActive: (editor) => activeKind(editor) === id,
    run: (editor) => {
      editor.chain().focus().turnInto(id).run();
    },
  })),
  ...([4, 5] as const).map((level): FormattingAction => ({
    id: `heading${level}`,
    label: `Heading ${level}`,
    isActive: (editor) => editor.isActive("heading", { level }),
    run: (editor) => editor.chain().focus().setHeading({ level }).run(),
  })),
];

export const markActions: FormattingAction[] = [
  {
    id: "bold",
    label: "Bold",
    shortcut: "Mod-b",
    isActive: (editor) => editor.isActive("bold"),
    run: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    id: "italic",
    label: "Italic",
    shortcut: "Mod-i",
    isActive: (editor) => editor.isActive("italic"),
    run: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: "strike",
    label: "Strike",
    shortcut: "Mod-Shift-s",
    isActive: (editor) => editor.isActive("strike"),
    run: (editor) => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: "code",
    label: "Code",
    shortcut: "Mod-e",
    isActive: (editor) => editor.isActive("code") || editor.isActive("codeBlock"),
    // v1: inline code for a selection, a code block otherwise.
    run: (editor) => {
      if (editor.state.selection.empty) editor.chain().focus().toggleCodeBlock().run();
      else editor.chain().focus().toggleCode().run();
    },
  },
  {
    id: "highlight",
    label: "Highlight",
    shortcut: "Mod-Shift-h",
    isActive: (editor) => editor.isActive("highlight"),
    // The last used colour, as Notion's shortcut; the plain highlight until one was used.
    run: (editor) => editor.chain().focus().applyLastColor().run(),
  },
];

export type ColorAction = FormattingAction & ColorChoice;

const capitalize = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

function colorAction(kind: ColorKind, color: Color | null): ColorAction {
  const noun = kind === "text" ? "text" : "background";
  return {
    id: `${kind}-${color ?? "default"}`,
    kind,
    color,
    label: `${capitalize(color ?? "default")} ${noun}`,
    isActive: (editor) => isColorActive(editor, { kind, color }),
    run: (editor) => editor.chain().focus().applyColor({ kind, color }).run(),
  };
}

// Notion's colour menu: default (no colour) and its nine colours, for text and for background.
export const textColorActions: ColorAction[] = [null, ...COLORS].map((color) =>
  colorAction("text", color),
);
export const backgroundColorActions: ColorAction[] = [null, ...COLORS].map((color) =>
  colorAction("background", color),
);

// The last used colour's action, for the menu's "Last used" entry.
export function lastColorAction(): ColorAction | null {
  const last = getLastColor();
  if (!last?.color) return null;
  const list = last.kind === "text" ? textColorActions : backgroundColorActions;
  return list.find((action) => action.color === last.color) ?? null;
}

export function getActiveBlockType(editor: Editor): FormattingAction {
  return blockTypeActions.find((action) => action.isActive(editor)) ?? blockTypeActions[0]!;
}

// Applies a link to the selection, or removes it when `href` is empty.
export function setLinkHref(editor: Editor, href: string) {
  const chain = editor.chain().focus().extendMarkRange("link");
  if (href.trim()) chain.setLink({ href: href.trim() }).run();
  else chain.unsetLink().run();
}
