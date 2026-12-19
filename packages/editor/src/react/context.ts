import { createContext, useContext } from "react";
import type { ReactElement, ReactNode } from "react";

// A code block's corner: its language and a copy button.
export type CodeBlockToolbarProps = {
  language: string | null;
  languages: string[];
  onLanguageChange: (language: string | null) => void;
  // False in a read-only editor: the language shows but cannot change; copying still works.
  isEditable: boolean;
  // Puts the block's text, as it is when called, on the clipboard.
  copy: () => Promise<void>;
};

// Render slots that node views read. Node views render inside EditorContent, so context reaches
// them without rebuilding the extensions when a slot changes.
export type EmbedRenderProps = {
  // The raw text between `![[` and `]]` (may include `#heading` or `#^block`).
  target: string;
  selected: boolean;
  // Rewrites the text between the brackets (an image's `|300`). Absent in a read-only editor.
  onTargetChange?: (target: string) => void;
};

// A table handle's menu: what the grip on a row or column offers. `icon` names the glyph, so the
// host's design system draws it.
export type TableHandleAction = {
  id: string;
  label: string;
  icon:
    | "insert-before"
    | "insert-after"
    | "move-before"
    | "move-after"
    | "align-left"
    | "align-center"
    | "align-right"
    | "duplicate"
    | "clear"
    | "delete";
  // Items are grouped by section, separated in the menu.
  section: "insert" | "move" | "align" | "edit" | "delete";
  isDisabled: boolean;
  // A checked state (the column's alignment).
  isSelected?: boolean;
  destructive?: boolean;
  onAction: () => void;
};

export type TableHandleProps = {
  axis: "row" | "column";
  actions: TableHandleAction[];
  // The editor keeps the handle and the row or column selection while the menu is open.
  onOpenChange: (open: boolean) => void;
};

// The block handle's menu (a click on the grip, Notion's ⋮⋮ menu). `turnInto` is empty for a
// block that cannot be turned (a table, an embed); the host draws it as a submenu.
export type BlockMenuItem = {
  id: string;
  label: string;
  isSelected?: boolean;
  onAction: () => void;
};

export type BlockMenuAction = BlockMenuItem & {
  icon: "duplicate" | "delete" | "move-up" | "move-down";
  // Keys for the menu to show, e.g. "Mod-d".
  shortcut?: string;
  isDisabled?: boolean;
  destructive?: boolean;
};

export type BlockMenuProps = {
  // The grip the menu opens from.
  trigger: HTMLElement;
  // What the block is, as the menu names it ("Heading 2", "Embed").
  label: string;
  // An embed's target (the text between `![[` and `]]`), so the host can name what it shows.
  embed: string | null;
  turnInto: BlockMenuItem[];
  // An image's left, center and right (ids are the alignments), the current one selected; empty
  // for any other block.
  align: BlockMenuItem[];
  actions: BlockMenuAction[];
  onClose: () => void;
};

// One line of a block handle button's tooltip, Notion's "**Drag** to move".
export type HandleHint = { action: string; result: string };

export type HandleHintProps = {
  // The button (the `+` or the grip): a focusable element with an interactive role, which the
  // host wraps in its tooltip.
  trigger: ReactElement;
  hints: readonly HandleHint[];
};

export type LydieEditorSlots = {
  renderCodeBlockToolbar?: (props: CodeBlockToolbarProps) => ReactNode;
  renderEmbed?: (props: EmbedRenderProps) => ReactNode;
};

export const LydieEditorSlotsContext = createContext<LydieEditorSlots>({});

export function useLydieEditorSlots() {
  return useContext(LydieEditorSlotsContext);
}
