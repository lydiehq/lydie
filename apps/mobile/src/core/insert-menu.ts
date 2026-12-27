// What the "+" and block buttons over the keyboard offer, as engine commands.
import type { TurnIntoType } from "@lydie/plume-lydie";

import { SLASH_ITEMS } from "../editor/typeahead";
import type { SlashItem } from "../editor/typeahead";

// The web's groups of the `/` list, by the item each starts with.
const GROUPS: Record<string, string> = {
  paragraph: "Basic",
  bulletList: "Lists",
  blockquote: "Blocks",
};

export type InsertSection = { title: string; items: SlashItem[] };

export function insertSections(): InsertSection[] {
  const sections: InsertSection[] = [];
  for (const item of SLASH_ITEMS) {
    const title = GROUPS[item.id];
    if (title) sections.push({ title, items: [item] });
    else sections.at(-1)!.items.push(item);
  }
  return sections;
}

// The web's names and order (TURN_INTO_OPTIONS in @lydie/editor, which is DOM code).
export const TURN_INTO: { id: TurnIntoType; label: string }[] = [
  { id: "paragraph", label: "Text" },
  { id: "heading1", label: "Heading 1" },
  { id: "heading2", label: "Heading 2" },
  { id: "heading3", label: "Heading 3" },
  { id: "bulletList", label: "Bulleted list" },
  { id: "orderedList", label: "Numbered list" },
  { id: "taskList", label: "To-do list" },
  { id: "toggle", label: "Toggle list" },
  { id: "codeBlock", label: "Code" },
  { id: "blockquote", label: "Quote" },
  { id: "callout", label: "Callout" },
  { id: "toggleHeading1", label: "Toggle heading 1" },
  { id: "toggleHeading2", label: "Toggle heading 2" },
  { id: "toggleHeading3", label: "Toggle heading 3" },
];

export type BlockAction = {
  id: "duplicate" | "moveUp" | "moveDown" | "delete";
  label: string;
  command: string;
  args: Record<string, unknown> | null;
  // Pressed several times in a row, so the panel stays.
  stays: boolean;
};

export const BLOCK_ACTIONS: BlockAction[] = [
  { id: "duplicate", label: "Duplicate", command: "duplicateBlock", args: null, stays: false },
  { id: "moveUp", label: "Move up", command: "moveBlock", args: { direction: "up" }, stays: true },
  {
    id: "moveDown",
    label: "Move down",
    command: "moveBlock",
    args: { direction: "down" },
    stays: true,
  },
  // The native view's own (`PlumeEditor.deleteBlock`): it selects the block and deletes that.
  { id: "delete", label: "Delete", command: "deleteBlock", args: null, stays: false },
];
