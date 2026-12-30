import { IMAGE_ALIGNS } from "@lydie/markdown/image-size";
// What the block handle's menu offers for the block at a position: turn it into another kind,
// align an image, duplicate it, move it, delete it (Notion's ⋮⋮ menu). Every action works on the block it was
// opened for, wherever the selection is.
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { copyOf } from "../extensions/copy-of";
import { embedSource } from "../extensions/embed";
import type { EmbedAttrs } from "../extensions/embed";
import { imageAlignOf, setImageAlign } from "../extensions/image-align";
import { canTurnRangeInto, TURN_INTO_OPTIONS, turnIntoTypeOf } from "../extensions/turn-into";
import type { BlockMenuAction, BlockMenuItem } from "./context";

const NAMES: Record<string, string> = {
  paragraph: "Text",
  blockquote: "Quote",
  codeBlock: "Code",
  callout: "Callout",
  table: "Table",
  image: "Image",
  embed: "Embed",
  horizontalRule: "Divider",
  mathBlock: "Equation",
  columnList: "Columns",
  footnoteDefinition: "Footnote",
  directive: "Block",
  rawBlock: "Block",
};

// Which block an action is for: the node at `pos` as it was when the menu opened.
export type BlockMenuTarget = { pos: number; type: string; size: number };

function current(editor: Editor, target: BlockMenuTarget) {
  const node = editor.state.doc.nodeAt(target.pos);
  // The block moved or changed under the open menu (a collaborator's edit): do nothing.
  if (!node || node.type.name !== target.type || node.nodeSize !== target.size) return null;
  return node;
}

export function blockMenuFor(
  editor: Editor,
  pos: number,
): {
  label: string;
  embed: string | null;
  turnInto: BlockMenuItem[];
  align: BlockMenuItem[];
  actions: BlockMenuAction[];
} | null {
  const { doc } = editor.state;
  const node = doc.nodeAt(pos);
  if (!node || !node.isBlock) return null;
  const $pos = doc.resolve(pos);
  const target: BlockMenuTarget = { pos, type: node.type.name, size: node.nodeSize };
  const range = { from: pos, to: pos + node.nodeSize };
  const kind = turnIntoTypeOf(node, $pos.parent);

  const turnInto: BlockMenuItem[] = [];
  for (const option of TURN_INTO_OPTIONS) {
    const selected = option.id === kind;
    if (!selected && !canTurnRangeInto(doc, range, option.id)) continue;
    turnInto.push({
      id: option.id,
      label: option.label,
      isSelected: selected,
      onAction: () => {
        if (selected || !current(editor, target)) return;
        editor.chain().focus().turnInto(option.id, range).run();
      },
    });
  }

  const align: BlockMenuItem[] = [];
  // An embed is an image when its view draws one (the plugin that draws embeds knows).
  const dom = node.type.name === "embed" ? editor.view.nodeDOM(pos) : null;
  const picture =
    node.type.name === "image" ||
    (dom instanceof HTMLElement && dom.querySelector("[data-image-frame]") !== null);
  const aligned = picture ? imageAlignOf(node) : undefined;
  if (aligned)
    for (const id of IMAGE_ALIGNS)
      align.push({
        id,
        label: id === "left" ? "Left" : id === "center" ? "Center" : "Right",
        isSelected: id === aligned,
        onAction: () => {
          if (id === aligned || !current(editor, target)) return;
          const tr = editor.state.tr;
          if (setImageAlign(tr, pos, id)) editor.view.dispatch(tr);
          editor.commands.focus();
        },
      });

  const index = $pos.index();
  const actions: BlockMenuAction[] = [
    {
      id: "duplicate",
      label: "Duplicate",
      icon: "duplicate",
      shortcut: "Mod-d",
      onAction: () => {
        const block = current(editor, target);
        if (!block) return;
        const tr = editor.state.tr.insert(range.to, copyOf(block));
        const inside = TextSelection.findFrom(tr.doc.resolve(range.to), 1, true);
        if (inside) tr.setSelection(inside);
        editor.view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
      },
    },
    {
      id: "move-up",
      label: "Move up",
      icon: "move-up",
      shortcut: "Mod-Shift-ArrowUp",
      isDisabled: index === 0,
      onAction: () => moveBlock(editor, target, "up"),
    },
    {
      id: "move-down",
      label: "Move down",
      icon: "move-down",
      shortcut: "Mod-Shift-ArrowDown",
      isDisabled: index >= $pos.parent.childCount - 1,
      onAction: () => moveBlock(editor, target, "down"),
    },
    {
      id: "delete",
      label: "Delete",
      icon: "delete",
      shortcut: "Delete",
      destructive: true,
      onAction: () => {
        if (!current(editor, target)) return;
        // deleteRange takes the list along when its only item goes, and keeps the document valid.
        const tr = editor.state.tr.deleteRange(range.from, range.to);
        const near = TextSelection.findFrom(tr.doc.resolve(tr.mapping.map(range.from)), -1, true);
        const after =
          near ?? TextSelection.findFrom(tr.doc.resolve(tr.mapping.map(range.from)), 1, true);
        if (after) tr.setSelection(after);
        editor.view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
      },
    },
  ];

  const embed = node.type.name === "embed" ? embedSource(node.attrs as EmbedAttrs) : null;
  const label =
    TURN_INTO_OPTIONS.find((o) => o.id === kind)?.label ??
    NAMES[node.type.name] ??
    (node.type.name === "heading" ? `Heading ${String(node.attrs.level)}` : "Block");
  return { label, embed, turnInto, align, actions };
}

// The block swaps places with its neighbour (the Notion shortcut's command, on this block).
function moveBlock(editor: Editor, target: BlockMenuTarget, direction: "up" | "down") {
  if (!current(editor, target)) return;
  // Selected as a whole, so the command moves this block (a caret in a toggle's line would move
  // only the line).
  editor.chain().focus().setNodeSelection(target.pos).moveBlock(direction).run();
}
