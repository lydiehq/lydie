// Notion's "Turn into" is Plume's preset's (@lydie/plume): a block (or a run of sibling blocks)
// becomes another kind in one step, its line and what hangs under it kept. This adds the menu's
// words and writes a new toggle's fold in this schema's form.
import { turnInto as plumeTurnInto } from "@lydie/plume";
import type { TurnIntoType } from "@lydie/plume";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import type { CalloutAttrs } from "./callout";

export type { TurnIntoType } from "@lydie/plume";
export { canTurnInto, canTurnRangeInto, turnIntoTargets, turnIntoTypeOf } from "@lydie/plume";

export type TurnIntoOption = { id: TurnIntoType; label: string };

// In Notion's order and words.
export const TURN_INTO_OPTIONS: readonly TurnIntoOption[] = [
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

// A Notion toggle is a callout of this kind whose first block is the line that shows when it is
// closed (`> [!toggle]-` in Markdown); a heading there makes it a toggle heading.
export const TOGGLE_KIND = "toggle";

export function isToggle(node: ProseMirrorNode | null | undefined): boolean {
  return node?.type.name === "callout" && (node.attrs as CalloutAttrs).kind === TOGGLE_KIND;
}

// False, and `tr` untouched, when the blocks cannot be turned.
export function turnInto(
  tr: Transaction,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  return plumeTurnInto(tr, range, type, "editor");
}
