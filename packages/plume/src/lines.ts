import { Fragment } from "prosemirror-model";
import type { Node as PMNode, Schema } from "prosemirror-model";

// The text of `blocks` on one line of inline content, a line break between blocks: for a place
// that holds a single paragraph, such as a cell of a Markdown table.
export function asOneLine(blocks: Fragment, schema: Schema, lineBreak = "hardBreak"): Fragment {
  const lines: Fragment[] = [];
  const add = (node: PMNode) => {
    if (node.isTextblock) {
      if (node.content.size) lines.push(node.content);
    } else if (node.isInline) lines.push(Fragment.from(node));
    else node.forEach(add);
  };
  blocks.forEach(add);
  const type = schema.nodes[lineBreak];
  let line = Fragment.empty;
  for (const next of lines) {
    if (line.size) line = line.append(Fragment.from(type ? type.create() : schema.text(" ")));
    line = line.append(next);
  }
  return line;
}

// Plain text for the pasteboard: a line per textblock, and for tables what spreadsheets take, a
// line per row with tabs between its cells.
export function plainText(content: Fragment, object: string): string {
  const lines: string[] = [];
  let inline = "";
  const text = (node: PMNode) => node.textBetween(0, node.content.size, " ", object);
  const isRow = (node: PMNode) =>
    node.type.spec.tableRole === "row" || node.type.name === "tableRow";
  const add = (node: PMNode) => {
    if (isRow(node)) {
      const cells: string[] = [];
      node.forEach((cell) => cells.push(text(cell).replace(/[\t\n]/g, " ")));
      lines.push(cells.join("\t"));
    } else if (node.isTextblock) {
      lines.push(node.textBetween(0, node.content.size, "\n", object));
    } else if (node.isLeaf) lines.push(object);
    else node.forEach(add);
  };
  content.forEach((node) => {
    if (node.isInline) inline += node.isText ? node.text! : object;
    else add(node);
  });
  if (inline) lines.push(inline);
  return lines.join("\n");
}
