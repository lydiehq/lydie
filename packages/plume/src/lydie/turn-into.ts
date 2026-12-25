// Notion's "Turn into", ported from @lydie/editor's turn-into.ts: sibling blocks become another
// kind in one step. Each block is read as its line and what hangs under it, which comes along.
import { Fragment } from "prosemirror-model";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorState, Transaction } from "prosemirror-state";

import { isToggle, newFold, TOGGLE_KIND } from "./toggles";
import type { FoldForm } from "./toggles";

export const TURN_INTO_TYPES = [
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulletList",
  "orderedList",
  "taskList",
  "toggle",
  "codeBlock",
  "blockquote",
  "callout",
  "toggleHeading1",
  "toggleHeading2",
  "toggleHeading3",
] as const;

export type TurnIntoType = (typeof TURN_INTO_TYPES)[number];

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const ITEMS = new Set(["listItem", "taskItem"]);
const LINES = new Set(["paragraph", "heading", "codeBlock"]);
const WRAPPERS = new Set(["blockquote", "callout", ...ITEMS]);

export function turnIntoTypeOf(node: PMNode, parent?: PMNode): TurnIntoType | null {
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

export function canTurnInto(node: PMNode): boolean {
  if (LINES.has(node.type.name)) return true;
  if (!WRAPPERS.has(node.type.name)) return false;
  const first = node.firstChild;
  return first ? LINES.has(first.type.name) : false;
}

type Split = { line: PMNode | null; rest: PMNode[] };

function splitBlock(node: PMNode): Split {
  if (LINES.has(node.type.name)) return { line: node, rest: [] };
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));
  const [first, ...rest] = children;
  if (first && LINES.has(first.type.name)) return { line: first, rest };
  return { line: null, rest: children };
}

function inlineOf(schema: Schema, line: PMNode | null): Fragment {
  if (!line) return Fragment.empty;
  if (line.type.name !== "codeBlock") return line.content;
  const out: PMNode[] = [];
  line.textContent.split("\n").forEach((part, i) => {
    if (i > 0) out.push(schema.nodes.hardBreak!.create());
    if (part) out.push(schema.text(part));
  });
  return Fragment.from(out);
}

function codeTextOf(line: PMNode | null): string {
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

function lineAs(schema: Schema, line: PMNode | null, type: TurnIntoType): PMNode {
  const { nodes } = schema;
  const level = /(\d)$/.exec(type)?.[1];
  if (type === "codeBlock") {
    const text = codeTextOf(line);
    const language = line?.type.name === "codeBlock" ? line.attrs.language : null;
    return nodes.codeBlock!.create({ language }, text ? schema.text(text) : null);
  }
  if (level && (type.startsWith("heading") || type.startsWith("toggleHeading"))) {
    return nodes.heading!.create({ level: Number(level) }, inlineOf(schema, line));
  }
  return nodes.paragraph!.create(null, inlineOf(schema, line));
}

function rebuild(
  schema: Schema,
  targets: readonly PMNode[],
  type: TurnIntoType,
  form: FoldForm | undefined,
): PMNode[] {
  const { nodes } = schema;
  const splits = targets.map(splitBlock);
  const lineFor = (line: PMNode | null) =>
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
        // A toggle keeps its fold; a new one is closed with nothing under its line, else open.
        const fold = isToggle(target)
          ? (target.attrs.fold ?? newFold(form, true))
          : newFold(form, rest.length > 0);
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

// The selection's sibling blocks; the caret in a list item's, toggle's or quote's line stands for
// the whole of it.
export function turnIntoTargets(state: EditorState): { from: number; to: number } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    return { from: selection.from, to: selection.to };
  }
  const range = selection.$from.blockRange(selection.$to);
  if (!range) return null;
  if (range.endIndex - range.startIndex > 1) return { from: range.start, to: range.end };
  let $block = state.doc.resolve(range.start);
  while ($block.depth > 0 && $block.index() === 0) {
    const wrapper = $block.parent;
    if (!WRAPPERS.has(wrapper.type.name)) break;
    // A plain callout's first paragraph is not its line: the callout has a title of its own.
    if (wrapper.type.name === "callout" && !isToggle(wrapper)) break;
    $block = state.doc.resolve($block.before());
  }
  const node = $block.nodeAfter;
  return node ? { from: $block.pos, to: $block.pos + node.nodeSize } : null;
}

function targetsOf(
  doc: PMNode,
  range: { from: number; to: number },
  type: TurnIntoType,
): PMNode[] | null {
  const $from = doc.resolve(range.from);
  const targets: PMNode[] = [];
  $from.parent.forEach((node, offset) => {
    const pos = $from.start() + offset;
    if (pos >= range.from && pos < range.to) targets.push(node);
  });
  if (targets.length === 0 || !targets.every(canTurnInto)) return null;
  if (targets.every((node) => turnIntoTypeOf(node, $from.parent) === type)) return null;
  return targets;
}

export function canTurnRangeInto(
  doc: PMNode,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  return targetsOf(doc, range, type) !== null;
}

// False, and `tr` untouched, when the blocks cannot be turned. The caret ends at the end of the
// first line. A new toggle's fold is written in `form`.
export function turnInto(
  tr: Transaction,
  range: { from: number; to: number },
  type: TurnIntoType,
  form?: FoldForm,
): boolean {
  const { doc } = tr;
  const { schema } = doc.type;
  const targets = targetsOf(doc, range, type);
  if (!targets) return false;
  const $from = doc.resolve(range.from);
  const parent = $from.parent;

  const blocks = rebuild(schema, targets, type, form);
  let start = range.from;
  if (LISTS.has(parent.type.name)) {
    // Items leave their list: what is before them stays a list, so does what is after.
    const listPos = $from.before();
    const startIndex = $from.index();
    const endIndex = startIndex + targets.length;
    const before: PMNode[] = [];
    const after: PMNode[] = [];
    parent.forEach((item, _offset, index) => {
      if (index < startIndex) before.push(item);
      else if (index >= endIndex) after.push(item);
    });
    const out: PMNode[] = [];
    if (before.length) out.push(parent.copy(Fragment.from(before)));
    out.push(...blocks);
    if (after.length) {
      const attrs =
        parent.type.name === "orderedList"
          ? { ...parent.attrs, start: Number(parent.attrs.start ?? 1) + endIndex }
          : parent.attrs;
      out.push(parent.type.create(attrs, after));
    }
    tr.replaceWith(listPos, listPos + parent.nodeSize, out);
    start = listPos + (before.length ? out[0]!.nodeSize : 0);
  } else {
    tr.replaceWith(range.from, range.to, blocks);
  }
  const end = start + blocks.reduce((size, node) => size + node.nodeSize, 0);
  const replaced = tr.steps.length;
  joinLists(tr, start, end);

  const at = tr.mapping.slice(replaced).map(start, 1);
  const caret = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, caret.$from.end()));
  return true;
}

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
