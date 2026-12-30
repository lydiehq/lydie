import { afterEach, expect, test } from "bun:test";

import { importDoc, parse, schema } from "@lydie/markdown";
import { CellSelection as PlumeCells, Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";

import { createLydieExtensions } from "./extensions/index";

const SOURCE = `| A | B | C |
| --- | --- | --- |
| d | e | f |

| 1 | 2 |
| --- | --- |
| 3 | 4 |
`;

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

// The position of the cell whose text is `text`.
function cellAt(doc: PMNode, text: string) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && /^table(Cell|Header)$/.test(node.type.name) && node.textContent === text)
      found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`no cell "${text}"`);
  return found;
}

type Target = { caret: string } | { cells: [string, string] };

// Copies the cells from `from` to `to` on the web, pastes them at `target` there and in a Plume
// session drawing tables as grids, and gives both documents and selections.
function both(copy: [string, string] | string, target: Target) {
  editor = new Editor({
    extensions: createLydieExtensions(),
    content: parse(SOURCE).doc.toJSON(),
  });
  const web = editor;
  const doc = web.state.doc;
  const slice =
    typeof copy === "string"
      ? null
      : new CellSelection(
          doc.resolve(cellAt(doc, copy[0])),
          doc.resolve(cellAt(doc, copy[1])),
        ).content();
  const select = (d: typeof doc, Cells: typeof CellSelection | typeof PlumeCells) =>
    "caret" in target
      ? TextSelection.create(d, cellAt(d, target.caret) + 3)
      : new Cells(d.resolve(cellAt(d, target.cells[0])), d.resolve(cellAt(d, target.cells[1])));

  web.view.dispatch(web.state.tr.setSelection(select(web.state.doc, CellSelection)));
  // A line of plain text, as prosemirror-view makes it a slice.
  const line = (text: string) =>
    new Slice(web.schema.nodes.paragraph!.create(null, web.schema.text(text)).content, 0, 0);
  const handled = web.view.someProp("handlePaste", (f) =>
    f(web.view, new ClipboardEvent("paste"), slice ?? line(copy as string)),
  );

  const session = new Session({
    ...lydiePreset(schema, { mac: true, tables: "grid" }),
    schema,
    doc: parse(SOURCE).doc,
    mac: true,
  });
  session.transact(session.state.tr.setSelection(select(session.state.doc, PlumeCells)));
  session.dispatch(
    slice
      ? { type: "paste", fragment: slice.toJSON(), rev: session.rev }
      : { type: "paste", text: copy as string, rev: session.rev },
  );
  const tables = (node: PMNode) =>
    importDoc(node)
      .toJSON()
      .content.filter((block: { type: string }) => block.type === "table");
  const { from, to } = session.state.selection;
  return {
    handled,
    ours: { tables: tables(session.state.doc), selection: [from, to] },
    theirs: {
      tables: tables(web.state.doc),
      selection: [web.state.selection.from, web.state.selection.to],
    },
  };
}

test.each<[string, [string, string] | string, Target]>([
  ["cells copied into the caret's cell, the table growing", ["A", "e"], { caret: "4" }],
  ["cells copied into a larger selection, repeated to fill it", ["A", "A"], { cells: ["1", "4"] }],
  ["cells copied into a smaller selection, cut to fit it", ["A", "f"], { cells: ["1", "2"] }],
  ["a line pasted into selected cells goes into each", "x", { cells: ["2", "4"] }],
])("as the web's table: %s", (_name, copy, target) => {
  const { handled, ours, theirs } = both(copy, target);
  expect(handled).toBe(true);
  expect(ours).toEqual(theirs);
});
