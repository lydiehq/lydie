import { Schema } from "prosemirror-model";

import type { SchemaJSON } from "./definition/format";

// The nodes and marks of TipTap's StarterKit, with task lists and highlight: enough for a
// host that has no schema of its own, and what `standardPreset` knows by name.
const STANDARD_SCHEMA = {
  topNode: "doc",
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: { level: { default: 1 } },
    },
    bulletList: { group: "block", content: "listItem+" },
    orderedList: { group: "block", content: "listItem+", attrs: { start: { default: 1 } } },
    listItem: { content: "paragraph block*", defining: true },
    taskList: { group: "block", content: "taskItem+" },
    taskItem: {
      content: "paragraph block*",
      defining: true,
      attrs: { checked: { default: false } },
    },
    blockquote: { group: "block", content: "block+", defining: true },
    codeBlock: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      attrs: { language: { default: null } },
    },
    horizontalRule: { group: "block" },
    image: {
      group: "block",
      atom: true,
      attrs: { src: { default: "" }, alt: { default: null }, title: { default: null } },
    },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true, selectable: false },
  },
  marks: {
    link: { attrs: { href: { default: "" }, title: { default: null } }, inclusive: false },
    bold: {},
    italic: {},
    strike: {},
    highlight: {},
    code: {},
  },
} satisfies SchemaJSON;

export const standardSchema = new Schema(
  STANDARD_SCHEMA as ConstructorParameters<typeof Schema>[0],
);
