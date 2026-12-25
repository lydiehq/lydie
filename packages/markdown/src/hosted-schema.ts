// The schema of a hosted page's shared document: the web editor's (`getLydieSchema()` in
// @lydie/editor, which a test there holds this to), without TipTap or a DOM. The names are
// Markdown's; `importDoc` turns such a document into this package's shape.
import { Schema } from "prosemirror-model";
import type { NodeSpec } from "prosemirror-model";

import { schema } from "./schema";

const markdown = (name: string): NodeSpec => schema.nodes[name]!.spec;

const list = { group: "block list" } as const;
const cell = { content: "block+" } as const;

// In the editor's order: ProseMirror fills content and sorts marks by it.
export const hostedSchema = new Schema({
  nodes: {
    paragraph: markdown("paragraph"),
    blockquote: markdown("blockquote"),
    bulletList: { ...markdown("bulletList"), ...list },
    doc: markdown("doc"),
    hardBreak: { ...markdown("hardBreak"), linebreakReplacement: true },
    heading: markdown("heading"),
    horizontalRule: markdown("horizontalRule"),
    listItem: markdown("listItem"),
    text: markdown("text"),
    orderedList: { ...markdown("orderedList"), ...list },
    taskList: { ...markdown("taskList"), ...list },
    taskItem: markdown("taskItem"),
    table: { ...markdown("table"), tableRole: "table" },
    tableCell: { ...markdown("tableCell"), ...cell, tableRole: "cell" },
    tableHeader: { ...markdown("tableHeader"), ...cell, tableRole: "header_cell" },
    tableRow: { ...markdown("tableRow"), tableRole: "row" },
    image: {
      group: "block",
      draggable: true,
      attrs: { src: { default: null }, alt: { default: null }, title: { default: null } },
    },
    codeBlock: markdown("codeBlock"),
    // `fold` is null, "open" or "closed" here; Markdown's is null, "+" or "-".
    callout: markdown("callout"),
    wikiLink: markdown("wikiLink"),
    embed: { ...markdown("embed"), draggable: true },
    mathInline: markdown("mathInline"),
    mathBlock: markdown("mathBlock"),
    footnoteReference: markdown("footnoteReference"),
    footnoteDefinition: { ...markdown("footnoteDefinition"), defining: true, isolating: true },
    directive: markdown("directive"),
    columnList: markdown("columnList"),
    column: markdown("column"),
    rawBlock: { ...markdown("rawBlock"), draggable: true },
    rawInline: markdown("rawInline"),
  },
  marks: {
    link: { attrs: { href: { default: null }, title: { default: null } }, inclusive: true },
    bold: {},
    italic: {},
    strike: {},
    code: { code: true },
    highlight: {},
  },
});
