// Notion's "Turn into": sibling blocks become another
// kind in one step. Each block is read as its line and what hangs under it, which comes along.
import { Fragment } from "prosemirror-model";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorState, Transaction } from "prosemirror-state";

import { cellAllows } from "../grid";
import type { Names, NodeRole } from "../names";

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

const isLine = (names: Names, node: PMNode) =>
  names.is(node, "paragraph") || names.is(node, "heading") || names.is(node, "codeBlock");
const isWrapper = (names: Names, node: PMNode) =>
  names.is(node, "quote") || names.mayFold(node) || names.is(node, "callout") || names.isItem(node);

const headingLevel = (node: PMNode) => {
  const level = Number(node.attrs.level);
  return level >= 1 && level <= 3 ? level : null;
};

export function turnIntoTypeOf(names: Names, node: PMNode, parent?: PMNode): TurnIntoType | null {
  if (names.is(node, "paragraph")) return "paragraph";
  if (names.is(node, "heading")) {
    const level = headingLevel(node);
    return level ? (`heading${level}` as TurnIntoType) : null;
  }
  if (names.is(node, "codeBlock")) return "codeBlock";
  if (names.is(node, "quote")) return "blockquote";
  if (names.is(node, "listItem"))
    return parent && names.is(parent, "orderedList") ? "orderedList" : "bulletList";
  if (names.is(node, "taskItem")) return "taskList";
  if (names.isToggle(node)) {
    const first = node.firstChild;
    const level = first && names.is(first, "heading") ? headingLevel(first) : null;
    return level ? (`toggleHeading${level}` as TurnIntoType) : "toggle";
  }
  return names.is(node, "callout") ? "callout" : null;
}

export function canTurnInto(names: Names, node: PMNode): boolean {
  if (isLine(names, node)) return true;
  if (!isWrapper(names, node)) return false;
  const first = node.firstChild;
  return first ? isLine(names, first) : false;
}

type Split = { line: PMNode | null; rest: PMNode[] };

function splitBlock(names: Names, node: PMNode): Split {
  if (isLine(names, node)) return { line: node, rest: [] };
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));
  const [first, ...rest] = children;
  if (first && isLine(names, first)) return { line: first, rest };
  return { line: null, rest: children };
}

function inlineOf(names: Names, schema: Schema, line: PMNode | null): Fragment {
  if (!line) return Fragment.empty;
  if (!names.is(line, "codeBlock")) return line.content;
  const out: PMNode[] = [];
  line.textContent.split("\n").forEach((part, i) => {
    if (i > 0) out.push(names.type(schema, "lineBreak")!.create());
    if (part) out.push(schema.text(part));
  });
  return Fragment.from(out);
}

function codeTextOf(names: Names, line: PMNode | null): string {
  if (!line) return "";
  if (names.is(line, "codeBlock")) return line.textContent;
  let text = "";
  line.forEach((child) => {
    text += names.is(child, "lineBreak")
      ? "\n"
      : child.isText
        ? (child.text ?? "")
        : child.textContent;
  });
  return text;
}

function lineAs(names: Names, schema: Schema, line: PMNode | null, type: TurnIntoType): PMNode {
  const node = (role: NodeRole) => names.type(schema, role)!;
  const level = /(\d)$/.exec(type)?.[1];
  if (type === "codeBlock") {
    const text = codeTextOf(names, line);
    const language = line && names.is(line, "codeBlock") ? line.attrs.language : null;
    return node("codeBlock").create({ language }, text ? schema.text(text) : null);
  }
  if (level && (type.startsWith("heading") || type.startsWith("toggleHeading"))) {
    return node("heading").create({ level: Number(level) }, inlineOf(names, schema, line));
  }
  return node("paragraph").create(null, inlineOf(names, schema, line));
}

function rebuild(
  names: Names,
  schema: Schema,
  targets: readonly PMNode[],
  type: TurnIntoType,
): PMNode[] {
  const node = (role: NodeRole) => names.type(schema, role)!;
  const splits = targets.map((target) => splitBlock(names, target));
  const lineFor = (line: PMNode | null) =>
    lineAs(names, schema, line, type.startsWith("toggleHeading") ? type : "paragraph");
  switch (type) {
    case "paragraph":
    case "heading1":
    case "heading2":
    case "heading3":
    case "codeBlock":
      return splits.flatMap(({ line, rest }) => [lineAs(names, schema, line, type), ...rest]);
    case "bulletList":
    case "orderedList": {
      const items = splits.map(({ line, rest }) =>
        node("listItem").create(null, [lineAs(names, schema, line, "paragraph"), ...rest]),
      );
      return [node(type).create(null, items)];
    }
    case "taskList": {
      const items = splits.map(({ line, rest }, i) =>
        node("taskItem").create(
          { checked: names.is(targets[i]!, "taskItem") && Boolean(targets[i]!.attrs.checked) },
          [lineAs(names, schema, line, "paragraph"), ...rest],
        ),
      );
      return [node("taskList").create(null, items)];
    }
    case "toggle":
    case "toggleHeading1":
    case "toggleHeading2":
    case "toggleHeading3":
      return splits.map(({ line, rest }, i) => {
        const target = targets[i]!;
        // A toggle keeps its fold; a new one is closed with nothing under its line, else open.
        const content = [lineFor(line), ...rest];
        const attribute = names.foldOf(target)?.attribute;
        if (!names.isToggle(target) || !attribute)
          return names.makeToggle(schema, rest.length > 0, content);
        const kept = target.attrs[attribute] ?? names.foldValue(target.type.name, true);
        const attrs = { ...names.toggle?.attributes, [attribute]: kept };
        return target.type.create(attrs, content);
      });
    case "blockquote":
    case "callout": {
      const content = splits.flatMap(({ line, rest }) => [
        lineAs(names, schema, line, "paragraph"),
        ...rest,
      ]);
      return [
        type === "blockquote"
          ? node("quote").create(null, content)
          : node("callout").create(null, content),
      ];
    }
  }
}

// Whether the schema has what a block of this kind is made of.
function canMake(names: Names, schema: Schema, type: TurnIntoType): boolean {
  const has = (...roles: NodeRole[]) => roles.every((role) => names.type(schema, role));
  if (!has("paragraph")) return false;
  if (type.startsWith("toggle"))
    return names.toggle !== null && (type === "toggle" || has("heading"));
  if (type.startsWith("heading")) return has("heading");
  switch (type) {
    case "bulletList":
    case "orderedList":
      return has(type, "listItem");
    case "taskList":
      return has("taskList", "taskItem");
    case "blockquote":
      return has("quote");
    case "codeBlock":
    case "callout":
      return has(type);
  }
  return true;
}

// The selection's sibling blocks; the caret in a list item's, toggle's or quote's line stands for
// the whole of it.
export function turnIntoTargets(
  names: Names,
  state: EditorState,
): { from: number; to: number } | null {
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
    if (!isWrapper(names, wrapper)) break;
    // A callout's first paragraph is not its line: the callout has a title of its own.
    if (names.mayFold(wrapper) && !names.isToggle(wrapper)) break;
    $block = state.doc.resolve($block.before());
  }
  const node = $block.nodeAfter;
  return node ? { from: $block.pos, to: $block.pos + node.nodeSize } : null;
}

function targetsOf(
  names: Names,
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
  if (targets.length === 0 || !targets.every((node) => canTurnInto(names, node))) return null;
  if (targets.every((node) => turnIntoTypeOf(names, node, $from.parent) === type)) return null;
  return targets;
}

export function canTurnRangeInto(
  names: Names,
  doc: PMNode,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  return targetsOf(names, doc, range, type) !== null;
}

// False, and `tr` untouched, when the blocks cannot be turned. The caret ends at the end of the
// first line.
export function turnInto(
  names: Names,
  tr: Transaction,
  range: { from: number; to: number },
  type: TurnIntoType,
): boolean {
  const { doc } = tr;
  const { schema } = doc.type;
  const targets = targetsOf(names, doc, range, type);
  if (!targets || !canMake(names, schema, type)) return false;
  const $from = doc.resolve(range.from);
  const parent = $from.parent;

  const blocks = rebuild(names, schema, targets, type);
  const index = $from.index();
  if (!cellAllows(parent, index, index + targets.length, Fragment.from(blocks))) return false;
  let start = range.from;
  if (names.isList(parent)) {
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
      const attrs = names.is(parent, "orderedList")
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
  joinLists(names, tr, start, end);

  const at = tr.mapping.slice(replaced).map(start, 1);
  const caret = TextSelection.findFrom(tr.doc.resolve(at), 1, true);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, caret.$from.end()));
  return true;
}

function joinLists(names: Names, tr: Transaction, start: number, end: number) {
  const $end = tr.doc.resolve(end);
  const after = $end.nodeAfter;
  const lastNew = $end.nodeBefore;
  if (after && lastNew && names.isList(after) && after.type === lastNew.type) {
    tr.join(end);
  }
  const $start = tr.doc.resolve(start);
  const before = $start.nodeBefore;
  const firstNew = $start.nodeAfter;
  if (before && firstNew && names.isList(before) && before.type === firstNew.type) {
    tr.join(start);
  }
}
