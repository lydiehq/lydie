import { Schema } from "prosemirror-model";

import { standardSchema } from "../src/index";

const cell = {
  content: "paragraph",
  isolating: true,
  attrs: {
    colspan: { default: 1 },
    rowspan: { default: 1 },
    colwidth: { default: null },
    align: { default: null },
  },
};

// The standard schema with tables, whose cells hold one paragraph as Markdown's do, and images in
// the line of text.
export const testSchema = new Schema({
  nodes: standardSchema.spec.nodes
    .update("image", {
      ...standardSchema.spec.nodes.get("image"),
      group: "inline",
      inline: true,
    })
    .addToEnd("table", { group: "block", content: "tableRow+", isolating: true })
    .addToEnd("tableRow", { content: "(tableCell | tableHeader)+" })
    .addToEnd("tableCell", cell)
    .addToEnd("tableHeader", cell),
  marks: standardSchema.spec.marks,
});
