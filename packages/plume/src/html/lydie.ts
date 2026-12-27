// Lydie's own blocks as the web editor writes them on the clipboard (`renderHTML` in
// @lydie/editor), so a callout copied on the phone is a callout on the web, and the other way.
import type { Node as PMNode, NodeType, Schema } from "prosemirror-model";

import type { HTMLElement } from "./parse";

type Attrs = Record<string, unknown>;

const NODES: Record<string, string> = {
  callout: "callout",
  embed: "embed",
  "math-block": "mathBlock",
  "raw-block": "rawBlock",
  directive: "directive",
  "column-list": "columnList",
  column: "column",
  "footnote-definition": "footnoteDefinition",
  "wiki-link": "wikiLink",
  "footnote-reference": "footnoteReference",
  "math-inline": "mathInline",
  "raw-inline": "rawInline",
};
const TYPES = Object.fromEntries(Object.entries(NODES).map(([type, node]) => [node, type]));

const textOf = (element: HTMLElement): string =>
  element.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

function json(text: string | undefined): Attrs {
  try {
    const value = JSON.parse(text ?? "{}") as unknown;
    return typeof value === "object" && value !== null ? (value as Attrs) : {};
  } catch {
    return {};
  }
}

// The web editor's schema, whose images are blocks, keeps a fold as "open" and "closed";
// Markdown's as "+" and "-".
const wordsForFolds = (schema: Schema) => schema.nodes.image?.isInline === false;

function attrsOf(type: string, attrs: Record<string, string>, schema: Schema): Attrs {
  const data = (name: string) => attrs[`data-${name}`] || null;
  switch (type) {
    case "callout": {
      const fold = data("fold");
      const open = fold === "open" || fold === "+";
      const closed = fold === "closed" || fold === "-";
      const forms = wordsForFolds(schema) ? ["open", "closed"] : ["+", "-"];
      return {
        kind: data("kind") ?? "note",
        title: data("title"),
        fold: open ? forms[0] : closed ? forms[1] : null,
      };
    }
    case "wikiLink":
    case "embed":
      return {
        target: attrs["data-target"] ?? "",
        heading: data("heading"),
        blockId: data("block-id"),
        alias: data("alias"),
      };
    case "directive":
      return { name: attrs["data-name"] ?? "", attrs: json(attrs["data-attrs"]) };
    case "column": {
      const width = Number(attrs["data-width"]);
      return { width: width > 0 ? width : null };
    }
    case "footnoteDefinition":
    case "footnoteReference":
      return { label: attrs["data-label"] ?? "" };
  }
  return {};
}

const CONTENT: Record<string, string> = {
  callout: "data-callout-content",
  directive: "data-directive-content",
};

export type Own = {
  type: NodeType;
  attrs: Attrs;
  // Where a container's blocks are; for the others the text they hold.
  content: HTMLElement;
  text: string;
};

// What Lydie block or inline node an element stands for, when the schema has it.
export function readOwn(element: HTMLElement, schema: Schema): Own | null {
  const name = NODES[element.attrs["data-type"] ?? ""];
  const type = name ? schema.nodes[name] : undefined;
  if (!name || !type) return null;
  const inner = element.children.filter((child): child is HTMLElement => typeof child !== "string");
  const marked = CONTENT[name];
  const content = marked
    ? inner.find((child) => marked in child.attrs)
    : name === "footnoteDefinition"
      ? inner.find((child) => child.tag === "div")
      : element;
  const text = element.attrs["data-source"] ?? textOf(element);
  return { type, attrs: attrsOf(name, element.attrs, schema), content: content ?? element, text };
}

export type Tag = { tag: string; attrs: Record<string, string>; before?: string; inside?: string };

const foldWord = (fold: unknown) =>
  fold === "+" || fold === "open" ? "open" : fold === "-" || fold === "closed" ? "closed" : null;

// The element for one of these nodes: `inside` wraps its blocks in a second one, `before` is
// what other apps show ahead of them (HTML). Null for any other node.
export function writeOwn(node: PMNode, escape: (text: string) => string): Tag | null {
  const type = TYPES[node.type.name];
  if (!type) return null;
  const attrs: Record<string, string> = { "data-type": type };
  const set = (name: string, value: unknown) => {
    if (value !== null && value !== undefined && value !== "")
      attrs[`data-${name}`] = `${value as string}`;
  };
  const link = () => {
    attrs["data-target"] = String(node.attrs.target);
    set("heading", node.attrs.heading);
    set("block-id", node.attrs.blockId);
    set("alias", node.attrs.alias);
  };
  switch (node.type.name) {
    case "callout": {
      const kind = String(node.attrs.kind);
      set("kind", kind);
      set("title", node.attrs.title);
      set("fold", foldWord(node.attrs.fold));
      const label = String(node.attrs.title || kind.charAt(0).toUpperCase() + kind.slice(1));
      // A toggle has no title of its own: its first block is its line.
      const before = kind === "toggle" ? "" : `<div data-callout-title="">${escape(label)}</div>`;
      return { tag: "div", attrs, before, inside: "data-callout-content" };
    }
    case "directive":
      set("name", node.attrs.name);
      set("attrs", JSON.stringify(node.attrs.attrs ?? {}));
      return { tag: "div", attrs, inside: "data-directive-content" };
    case "footnoteDefinition":
      set("label", node.attrs.label);
      return { tag: "div", attrs, inside: "" };
    case "column":
      set("width", node.attrs.width);
      return { tag: "div", attrs };
    case "wikiLink":
      link();
      return { tag: "a", attrs };
    case "embed":
      link();
      return { tag: "div", attrs };
    case "footnoteReference":
      set("label", node.attrs.label);
      return { tag: "sup", attrs };
    case "mathInline":
    case "rawInline":
      return { tag: "span", attrs };
  }
  return { tag: "div", attrs };
}
