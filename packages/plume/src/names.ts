import type { MarkType, Node as PMNode, NodeType, Schema } from "prosemirror-model";

import type { HtmlSpec } from "./definition/format";

// What the engine calls the nodes and marks its built-ins know how to edit. A definition says which
// of the schema's fill the roles it has; a built-in that needs one that is not filled does nothing.
export const NODE_ROLES = [
  "paragraph",
  "lineBreak",
  "heading",
  "codeBlock",
  "quote",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "callout",
  "columnList",
  "column",
  "rule",
  "image",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
] as const;
export const MARK_ROLES = [
  "bold",
  "italic",
  "strike",
  "highlight",
  "underline",
  "code",
  "link",
] as const;

export type NodeRole = (typeof NODE_ROLES)[number];
export type MarkRole = (typeof MARK_ROLES)[number];
export type Roles = { [role in NodeRole | MarkRole]?: string };

// How a container keeps its fold: an attribute that is null when it does not fold.
export type Fold = {
  attribute: string;
  // The words for open and closed. A change keeps to the pair a node uses, a new fold is written in
  // the first.
  values: [open: string, closed: string][];
  // Its first child is its line when this attribute is so (a toggle): closed, it still shows.
  line?: { attribute: string; is: unknown };
};

// How a new toggle is made: the node and its attributes besides the fold.
export type ToggleSpec = { node: string; attributes?: Record<string, unknown> };

export class Names {
  private readonly byName = new Map<string, NodeRole | MarkRole>();

  constructor(
    readonly roles: Roles,
    readonly folds: Readonly<Record<string, Fold>> = {},
    readonly toggle: ToggleSpec | null = null,
    // The elements blocks without a role are on the clipboard, by node name.
    readonly html: Readonly<Record<string, HtmlSpec>> = {},
  ) {
    for (const role of Object.keys(roles) as (NodeRole | MarkRole)[]) {
      const name = roles[role];
      if (name !== undefined) this.byName.set(name, role);
    }
  }

  roleOf(name: string): NodeRole | MarkRole | undefined {
    return this.byName.get(name);
  }

  is(node: PMNode | null | undefined, role: NodeRole): boolean {
    const name = this.roles[role];
    return name !== undefined && node?.type.name === name;
  }

  type(schema: Schema, role: NodeRole): NodeType | undefined {
    const name = this.roles[role];
    return name === undefined ? undefined : schema.nodes[name];
  }

  mark(schema: Schema, role: MarkRole): MarkType | undefined {
    const name = this.roles[role];
    return name === undefined ? undefined : schema.marks[name];
  }

  isList(node: PMNode): boolean {
    return this.is(node, "bulletList") || this.is(node, "orderedList") || this.is(node, "taskList");
  }

  isItem(node: PMNode): boolean {
    return this.is(node, "listItem") || this.is(node, "taskItem");
  }

  isTablePart(node: PMNode): boolean {
    return (
      this.is(node, "table") ||
      this.is(node, "tableRow") ||
      this.is(node, "tableCell") ||
      this.is(node, "tableHeader")
    );
  }

  foldOf(node: PMNode | null | undefined): Fold | null {
    return (node && this.folds[node.type.name]) || null;
  }

  // Whether a node is of a kind that may fold, whether or not this one does.
  mayFold(node: PMNode | null | undefined): boolean {
    return this.foldOf(node) !== null;
  }

  isToggle(node: PMNode | null | undefined): boolean {
    const line = this.foldOf(node)?.line;
    return line !== undefined && node!.attrs[line.attribute] === line.is;
  }

  isFoldable(node: PMNode): boolean {
    const fold = this.foldOf(node);
    const value = fold ? node.attrs[fold.attribute] : null;
    return value !== null && value !== undefined;
  }

  isClosed(node: PMNode): boolean {
    const fold = this.foldOf(node);
    return fold !== null && fold.values.some((pair) => pair[1] === node.attrs[fold.attribute]);
  }

  // The node's attributes with its fold open or closed, in the words it uses.
  folded(node: PMNode, open: boolean): Record<string, unknown> {
    const fold = this.foldOf(node)!;
    return { ...node.attrs, [fold.attribute]: this.foldValue(node.type.name, open, node) };
  }

  foldValue(name: string, open: boolean, like?: PMNode): string {
    const { attribute, values } = this.folds[name]!;
    const now = like?.attrs[attribute] as string | undefined;
    const pair = values.find((words) => words.includes(now!)) ?? values[0]!;
    return pair[open ? 0 : 1];
  }

  // A new toggle around `content`.
  makeToggle(schema: Schema, open: boolean, content: PMNode[]): PMNode {
    const { node, attributes } = this.toggle!;
    const attrs = { ...attributes, [this.folds[node]!.attribute]: this.foldValue(node, open) };
    return schema.nodes[node]!.create(attrs, content);
  }
}

// The names TipTap's StarterKit and table extensions use: what a schema has until a definition says
// otherwise.
export const STANDARD_ROLES: Roles = {
  paragraph: "paragraph",
  lineBreak: "hardBreak",
  heading: "heading",
  codeBlock: "codeBlock",
  quote: "blockquote",
  bulletList: "bulletList",
  orderedList: "orderedList",
  taskList: "taskList",
  listItem: "listItem",
  taskItem: "taskItem",
  rule: "horizontalRule",
  image: "image",
  table: "table",
  tableRow: "tableRow",
  tableCell: "tableCell",
  tableHeader: "tableHeader",
  bold: "bold",
  italic: "italic",
  strike: "strike",
  highlight: "highlight",
  underline: "underline",
  code: "code",
  link: "link",
};

const standard = new Names(STANDARD_ROLES);
const known = new WeakMap<Schema, Names>();

// Selections and slices are made where no definition is at hand; they find its names by the schema.
// Definitions loaded on one schema add up, whatever their order.
export const namesOf = (schema: Schema): Names => known.get(schema) ?? standard;
export function setNames(schema: Schema, names: Names) {
  const held = known.get(schema);
  if (!held) known.set(schema, names);
  else
    known.set(
      schema,
      new Names(
        { ...held.roles, ...names.roles },
        { ...held.folds, ...names.folds },
        names.toggle ?? held.toggle,
        { ...held.html, ...names.html },
      ),
    );
}
