// Notion's "Turn into": a block (or a run of sibling blocks) becomes another kind of block in one
// step. Each block is read as its line (the text it shows) and what hangs under it (a list item's
// nested blocks, a toggle's content), then rebuilt as the new kind: lines keep their inline
// content, what hangs under them comes along. A list item leaves its list, which splits around
// it; a new list joins a list of its kind beside it.
import { Fragment } from "@tiptap/pm/model";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";

import type { CalloutAttrs } from "./callout";

export type TurnIntoType =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "toggle"
  | "toggleHeading1"
  | "toggleHeading2"
  | "toggleHeading3"
  | "blockquote"
  | "callout"
  | "codeBlock";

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

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const ITEMS = new Set(["listItem", "taskItem"]);
// Blocks whose text is a line: they can be turned into something else, and back.
const LINES = new Set(["paragraph", "heading", "codeBlock"]);
const WRAPPERS = new Set(["blockquote", "callout", ...ITEMS]);

// What kind a block is, as the menu names it; null for blocks that cannot be turned (tables,
// embeds, math, rows of columns, …).
export function turnIntoTypeOf(
  node: ProseMirrorNode,
  parent?: ProseMirrorNode,
): TurnIntoType | null {
  switch (node.type.name) {
    case "paragraph":
      return "paragraph";
    case "heading": {
      const level = Number(node.attrs.level);
      return level >= 1 && level <= 3 ? (`heading${level}` as TurnIntoType) : null;
    }
    case "codeBlock":
      return "codeBlock";
    case "blockquote":
      return "blockquote";
    case "listItem":
      return parent?.type.name === "orderedList" ? "orderedList" : "bulletList";
    case "taskItem":
      return "taskList";
    case "callout": {
      if (!isToggle(node)) return "callout";
      const first = node.firstChild;
      if (first?.type.name !== "heading") return "toggle";
      const level = Number(first.attrs.level);
      return level >= 1 && level <= 3 ? (`toggleHeading${level}` as TurnIntoType) : "toggle";
    }
    default:
      return null;
  }
}

// Whether a block can be turned into something else.
export function canTurnInto(node: ProseMirrorNode): boolean {
  if (LINES.has(node.type.name)) return true;
  if (!WRAPPERS.has(node.type.name)) return false;
  // A wrapper turns when its first block is a line (a callout that starts with a table does not).
  const first = node.firstChild;
  return first ? LINES.has(first.type.name) : false;
}

type Split = { line: ProseMirrorNode | null; rest: ProseMirrorNode[] };

function splitBlock(node: ProseMirrorNode): Split {
  if (LINES.has(node.type.name)) return { line: node, rest: [] };
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => children.push(child));
  const [first, ...rest] = children;
  if (first && LINES.has(first.type.name)) return { line: first, rest };
  return { line: null, rest: children };
}

// The line's inline content for a paragraph or heading: a code block's text keeps its line breaks.
function inlineOf(schema: Schema, line: ProseMirrorNode | null): Fragment {
  if (!line) return Fragment.empty;
  if (line.type.name !== "codeBlock") return line.content;
  const out: ProseMirrorNode[] = [];
  line.textContent.split("\n").forEach((part, i) => {
    if (i > 0) out.push(schema.nodes.hardBreak!.create());
    if (part) out.push(schema.text(part));
  });
  return Fragment.from(out);
}

function codeTextOf(line: ProseMirrorNode | null): string {
  if (!line) return "";
  if (line.type.name === "codeBlock") return line.textContent;
  let text = "";
  line.forEach((child) => {
    text +=
      child.type.name === "hardBreak"
        ? "\n"
        : child.isText
          ? (child.text ?? "")
          : child.textContent;
  });
  return text;
}

function lineAs(schema: Schema, line: ProseMirrorNode | null, type: TurnIntoType): ProseMirrorNode {
  const { nodes } = schema;
  const level = /(\d)$/.exec(type)?.[1];
  if (type === "codeBlock") {
    const text = codeTextOf(line);
    const language =
      line?.type.name === "codeBlock" ? (line.attrs.language as string | null) : null;
    return nodes.codeBlock!.create({ language }, text ? schema.text(text) : null);
  }
  if (level && (type.startsWith("heading") || type.startsWith("toggleHeading"))) {
    return nodes.heading!.create({ level: Number(level) }, inlineOf(schema, line));
  }
  return nodes.paragraph!.create(null, inlineOf(schema, line));
}

// The blocks the targets become, in order.
function rebuild(
  schema: Schema,
  targets: readonly ProseMirrorNode[],
  type: TurnIntoType,
): ProseMirrorNode[] {
  const { nodes } = schema;
  const splits = targets.map(splitBlock);
  // A heading or a paragraph can head a toggle; a list item's and a quote's first block is text.
  const lineFor = (line: ProseMirrorNode | null) =>
    lineAs(schema, line, type.startsWith("toggleHeading") ? type : "paragraph");
  switch (type) {
    case "paragraph":
    case "heading1":
    case "heading2":
    case "heading3":
    case "codeBlock":
      return splits.flatMap(({ line, rest }) => [lineAs(schema, line, type), ...rest]);
    case "bulletList":
    case "orderedList": {
      const items = splits.map(({ line, rest }) =>
        nodes.listItem!.create(null, [lineAs(schema, line, "paragraph"), ...rest]),
      );
      return [nodes[type]!.create(null, items)];
    }
    case "taskList": {
      const items = splits.map(({ line, rest }, i) =>
        nodes.taskItem!.create(
          { checked: targets[i]!.type.name === "taskItem" && Boolean(targets[i]!.attrs.checked) },
          [lineAs(schema, line, "paragraph"), ...rest],
        ),
      );
      return [nodes.taskList!.create(null, items)];
    }
    case "toggle":
    case "toggleHeading1":
    case "toggleHeading2":
    case "toggleHeading3":
      return splits.map(({ line, rest }, i) => {
        const target = targets[i]!;
        // A toggle stays as open or closed as it was; a new one with nothing under its line is
        // closed (Enter then starts the next toggle, as in Notion), one with blocks under it open.
        const fold = isToggle(target)
          ? ((target.attrs as CalloutAttrs).fold ?? "open")
          : rest.length
            ? "open"
            : "closed";
        return nodes.callout!.create({ kind: TOGGLE_KIND, title: null, fold }, [
          lineFor(line),
          ...rest,
        ]);
      });
    case "blockquote":
    case "callout": {
      const content = splits.flatMap(({ line, rest }) => [
        lineAs(schema, line, "paragraph"),
        ...rest,
      ]);
      return [
        type === "blockquote"
          ? nodes.blockquote!.create(null, content)
          : nodes.callout!.create({ kind: "note", title: null, fold: null }, content),
      ];
    }
  }
}

// The sibling blocks the command acts on: a selected block, or the blocks of the selection (a
// list item, a toggle or a quote when the caret is in its line).
export function turnIntoTargets(state: EditorState): { from: number; to: number } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    return { from: selection.from, to: selection.to };
  }
  const range = selection.$from.blockRange(selection.$to);
  if (!range) return null;
  if (range.endIndex - range.startIndex > 1) return { from: range.start, to: range.end };
  // One block: the line of a list item, a toggle or a quote stands for the whole of it.
  let $block = state.doc.resolve(range.start);
  while ($block.depth > 0 && $block.index() === 0) {
    const wrapper = $block.parent;
    if (!WRAPPERS.has(wrapper.type.name)) break;
    // A plain callout's first paragraph is not its line (the callout has a title of its own).
    if (wrapper.type.name === "callout" && !isToggle(wrapper)) break;
    $block = state.doc.resolve($block.before());
  }
  const node = $block.nodeAfter;
  return node ? { from: $block.pos, to: $block.pos + node.nodeSize } : null;
}

// Whether the sibling blocks between `from` and `to` can be turned into `type`, and which they are.
function targetsOf(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  type: TurnIntoType,
): ProseMirrorNode[] | null {
  const $from = doc.resolve(range.from);
  const targets: ProseMirrorNode[] = [];
  $from.parent.forEach((node, offset) => {
    const pos = $from.start() + offset;
    if (pos >= range.from && pos < range.to) targets.push(node);
  });
  if (targets.length === 0 || !targets.every(canTurnInto)) return null;
  if (targets.every((node) => turnIntoTypeOf(node, $from.parent) === type)) return null;
  return targets;
}

export function canTurnRangeInto(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  return targetsOf(doc, range, type) !== null;
}

// Turns the sibling blocks between `from` and `to` (positions before the first and after the
// last) into `type`, in `tr`. False, and `tr` untouched, when they cannot be turned. The caret
// ends at the end of the first line.
export function turnInto(
  tr: Transaction,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  const { doc } = tr;
  const { schema } = doc.type;
  const targets = targetsOf(doc, range, type);
  if (!targets) return false;
  const $from = doc.resolve(range.from);
  const parent = $from.parent;

  const blocks = rebuild(schema, targets, type);
  let start = range.from;
  if (LISTS.has(parent.type.name)) {
    // Items leave their list: what is before them stays a list, so does what is after.
    const listPos = $from.before();
    const startIndex = $from.index();
    const endIndex = startIndex + targets.length;
    const before: ProseMirrorNode[] = [];
    const after: ProseMirrorNode[] = [];
    parent.forEach((item, _offset, index) => {
      if (index < startIndex) before.push(item);
      else if (index >= endIndex) after.push(item);
    });
    const out: ProseMirrorNode[] = [];
    if (before.length) out.push(parent.copy(Fragment.from(before)));
    out.push(...blocks);
    if (after.length) {
      // An ordered list's numbering goes on after the items that left.
      const attrs =
        parent.type.name === "orderedList"
          ? { ...parent.attrs, start: Number(parent.attrs.start ?? 1) + endIndex }
          : parent.attrs;
      out.push(parent.type.create(attrs, after));
    }
    // Valid wherever the list was: a nested list is never an item's first block, so blocks fit.
    tr.replaceWith(listPos, listPos + parent.nodeSize, out);
    start = listPos + (before.length ? out[0]!.nodeSize : 0);
  } else {
    tr.replaceWith(range.from, range.to, blocks);
  }
  const end = start + blocks.reduce((size, node) => size + node.nodeSize, 0);
  const replaced = tr.steps.length;
  joinLists(tr, start, end);

  // The caret at the end of the first line.
  const at = tr.mapping.slice(replaced).map(start, 1);
  const caret = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, caret.$from.end()));
  tr.scrollIntoView();
  return true;
}

// A new list next to a list of its kind becomes part of it (both sides), as typing `- ` does.
function joinLists(tr: Transaction, start: number, end: number) {
  const $end = tr.doc.resolve(end);
  const after = $end.nodeAfter;
  const lastNew = $end.nodeBefore;
  if (after && lastNew && LISTS.has(after.type.name) && after.type === lastNew.type) {
    tr.join(end);
  }
  const $start = tr.doc.resolve(start);
  const before = $start.nodeBefore;
  const firstNew = $start.nodeAfter;
  if (before && firstNew && LISTS.has(before.type.name) && before.type === firstNew.type) {
    tr.join(start);
  }
}
