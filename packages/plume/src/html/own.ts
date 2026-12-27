// Blocks and inline nodes no other app knows, as the elements a definition gives them
// (`Block.html`), so what is copied in one app that has them is the same block in another.
import type { Node as PMNode, NodeType, Schema } from "prosemirror-model";

import type { HtmlSpec, Json } from "../definition/format";
import { textOf } from "../definition/values";
import type { Attributes } from "../definition/values";
import type { Names } from "../names";
import type { HTMLElement } from "./parse";

const textIn = (element: HTMLElement): string =>
  element.children.map((child) => (typeof child === "string" ? child : textIn(child))).join("");

function json(text: string): Attributes | null {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null ? (value as Attributes) : null;
  } catch {
    return null;
  }
}

function read(
  as: "json" | "number" | "fold" | undefined,
  text: string,
  names: Names,
  node: string,
): unknown {
  switch (as) {
    case "json":
      return json(text);
    case "number":
      return Number(text) > 0 ? Number(text) : null;
    case "fold": {
      const pairs = [["open", "closed"], ...(names.folds[node]?.values ?? [])];
      for (const [open, closed] of pairs) {
        if (text === open) return names.foldValue(node, true);
        if (text === closed) return names.foldValue(node, false);
      }
      return null;
    }
  }
  return text;
}

export type Own = {
  type: NodeType;
  attrs: Attributes;
  // Where a container's blocks are; for the others the text they hold.
  content: HTMLElement;
  text: string;
};

// What block or inline node an element stands for, when the definition and the schema have it.
export function readOwn(element: HTMLElement, schema: Schema, names: Names): Own | null {
  const said = element.attrs["data-type"];
  if (!said) return null;
  const name = Object.keys(names.html).find((node) => names.html[node]!.type === said);
  const type = name === undefined ? undefined : schema.nodes[name];
  if (name === undefined || !type) return null;
  const html = names.html[name]!;
  const inner = element.children.filter((child): child is HTMLElement => typeof child !== "string");
  const content = html.content
    ? inner.find((child) => html.content! in child.attrs)
    : html.content === ""
      ? inner.find((child) => child.tag === "div")
      : element;
  const text = element.attrs["data-source"] ?? textIn(element);
  const attrs: Attributes = {};
  for (const [attribute, { data, as, or }] of Object.entries(html.attributes ?? {})) {
    const held = element.attrs[`data-${data}`];
    attrs[attribute] = (held ? read(as, held, names, name) : null) ?? or ?? null;
  }
  if (html.textAttribute !== undefined) attrs[html.textAttribute] = text;
  return { type, attrs, content: content ?? element, text };
}

export type Tag = {
  tag: string;
  attrs: Record<string, string>;
  // What other apps show ahead of the content (HTML).
  before: string;
  // The attribute of a second element around the content ("" for none).
  inside?: string;
  // What other apps show of a node whose content is not blocks.
  text: string;
};

function written(html: HtmlSpec, node: PMNode, names: Names): Record<string, string> {
  const attrs: Record<string, string> = { "data-type": html.type };
  for (const [attribute, { data, as, always }] of Object.entries(html.attributes ?? {})) {
    let value = node.attrs[attribute] as Json | undefined;
    if (as === "json") value = JSON.stringify(value ?? {});
    else if (as === "fold")
      value = names.isFoldable(node) ? (names.isClosed(node) ? "closed" : "open") : null;
    if (always || (value !== null && value !== undefined && value !== ""))
      attrs[`data-${data}`] = String(value);
  }
  return attrs;
}

// The element for one of these nodes; null for any other node.
export function writeOwn(node: PMNode, names: Names, escape: (text: string) => string): Tag | null {
  const html = names.html[node.type.name];
  if (!html) return null;
  const { tag, content, caption, text } = html;
  // A toggle has no caption of its own: its first block is its line.
  const before =
    caption && !names.isToggle(node)
      ? `<div ${caption.data}="">${escape(textOf(caption.text, node))}</div>`
      : "";
  return {
    tag,
    attrs: written(html, node, names),
    before,
    ...(content === undefined ? {} : { inside: content }),
    text: text === undefined ? node.textContent : textOf(text, node),
  };
}
