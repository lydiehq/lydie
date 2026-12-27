import { Fragment } from "prosemirror-model";
import type { Node as PMNode } from "prosemirror-model";
import type { Command } from "prosemirror-state";

import { everyChild } from "../grid";
import { namesOf } from "../names";

// A cell's text as `editCell` takes it back: a line for each paragraph and line break.
export function cellText(cell: PMNode): string {
  return cell.textBetween(0, cell.content.size, "\n", (leaf) =>
    namesOf(leaf.type.schema).is(leaf, "lineBreak") ? "\n" : "",
  );
}

// The cell at `row` and `column` of the table at `pos`, holding `text` as its content allows:
// inline content or one paragraph, with hard breaks between lines, or a paragraph a line where
// the cell had several.
export function editCell(table: PMNode, pos: number, payload: unknown): Command {
  return (state, dispatch) => {
    const { row, column, text } = (payload ?? {}) as {
      row?: unknown;
      column?: unknown;
      text?: unknown;
    };
    if (!Number.isInteger(row) || !Number.isInteger(column) || typeof text !== "string")
      return false;
    const line = table.maybeChild(row as number);
    const cell = line?.maybeChild(column as number);
    if (!line || !cell) return false;
    let at = pos + 1;
    for (let index = 0; index < (row as number); index++) at += table.child(index).nodeSize;
    at += 1;
    for (let index = 0; index < (column as number); index++) at += line.child(index).nodeSize;
    const { schema } = state;
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const inline: PMNode[] = [];
    lines.forEach((part, index) => {
      if (index > 0)
        inline.push(namesOf(schema).type(schema, "lineBreak")?.create() ?? schema.text(" "));
      if (part) inline.push(schema.text(part));
    });
    let content: Fragment;
    if (cell.type.inlineContent) {
      content = Fragment.from(inline);
    } else {
      const block = cell.type.contentMatch.defaultType;
      if (!block?.isTextblock || !everyChild(cell, (child) => child.type === block)) return false;
      content =
        cell.childCount > 1
          ? Fragment.from(lines.map((line) => block.create(null, line ? schema.text(line) : null)))
          : Fragment.from(block.create(null, inline));
    }
    if (!cell.type.validContent(content)) return false;
    dispatch?.(state.tr.replaceWith(at + 1, at + cell.nodeSize - 1, content));
    return true;
  };
}
