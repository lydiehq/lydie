import type { Editor } from "@tiptap/core";

import { editorFormat } from "./extensions/plume";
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

const LIST_KINDS: Record<string, TurnIntoType> = {
  bulletList: "bulletList",
  orderedList: "orderedList",
  taskList: "taskList",
};

// The kinds of the blocks the selection covers, as "Turn into" names them; a list counts as a
// block of its kind.
function selectedKinds(editor: Editor): (TurnIntoType | null)[] {
  const { state } = editor;
  const range = turnIntoTargets(state);
  if (!range) return [];
  const $from = state.doc.resolve(range.from);
  const kinds: (TurnIntoType | null)[] = [];
  state.doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (pos < range.from) return true;
    kinds.push(LIST_KINDS[node.type.name] ?? turnIntoTypeOf(node, $from.parent));
    return false;
  });
  return kinds;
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
    // As Notion, the first block's kind, also when the selection covers blocks of other kinds.
    isActive: (editor) => selectedKinds(editor)[0] === id,
    run: (editor) => {
      editor.chain().focus().turnInto(id).run();
    },
  })),
  ...([4, 5] as const).map((level): FormattingAction => ({
    id: `heading${level}`,
    label: `Heading ${level}`,
    isActive: (editor) => {
      const block = editorFormat(editor)?.block;
      return block?.type === "heading" && block.attrs.level === level;
    },
    run: (editor) => editor.chain().focus().setHeading({ level }).run(),
  })),
];

// As TipTap's isActive and the preset's toggles read it: on when it covers the whole selection,
// where pressing takes it off.
const hasMark = (editor: Editor, name: string) =>
  editorFormat(editor)?.marks.includes(name) ?? false;

export const markActions: FormattingAction[] = [
  {
    id: "bold",
    label: "Bold",
    shortcut: "Mod-b",
    isActive: (editor) => hasMark(editor, "bold"),
    run: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    id: "italic",
    label: "Italic",
    shortcut: "Mod-i",
    isActive: (editor) => hasMark(editor, "italic"),
    run: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: "strike",
    label: "Strike",
    shortcut: "Mod-Shift-s",
    isActive: (editor) => hasMark(editor, "strike"),
    run: (editor) => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: "code",
    label: "Code",
    shortcut: "Mod-e",
    isActive: (editor) =>
      hasMark(editor, "code") || editorFormat(editor)?.block?.type === "codeBlock",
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
    isActive: (editor) => hasMark(editor, "highlight"),
    run: (editor) => editor.chain().focus().toggleHighlight().run(),
  },
];

// The selection is read once, not once per kind.
function activeOf(editor: Editor, kinds: (TurnIntoType | null)[]): FormattingAction {
  const first = kinds[0];
  return (
    (first ? blockTypeActions.find((action) => action.id === first) : undefined) ??
    blockTypeActions.slice(TURN_INTO_OPTIONS.length).find((action) => action.isActive(editor)) ??
    blockTypeActions[0]!
  );
}

export function getActiveBlockType(editor: Editor): FormattingAction {
  return activeOf(editor, selectedKinds(editor));
}

// What the block type control is labelled: Notion's "Multiple types" when the selection covers
// blocks of different kinds, otherwise the active kind.
export function getBlockTypeLabel(editor: Editor): string {
  const kinds = selectedKinds(editor);
  if (kinds.some((kind) => kind !== kinds[0])) return "Multiple types";
  return activeOf(editor, kinds).label;
}

// Applies a link to the selection, or removes it when `href` is empty.
export function setLinkHref(editor: Editor, href: string) {
  const chain = editor.chain().focus().extendMarkRange("link");
  if (href.trim()) chain.setLink({ href: href.trim() }).run();
  else chain.unsetLink().run();
}
