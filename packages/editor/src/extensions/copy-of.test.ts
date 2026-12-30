import { afterEach, beforeAll, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import * as Y from "yjs";

import { blockMenuFor } from "../react/block-menu";
import { createLydieExtensions, loadCollaboration } from "./index";
import { editTable } from "./table-tools";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const undo of cleanups.splice(0)) undo();
});

function open(document: Y.Doc) {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document } }),
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

// The page as someone else has it, who has not heard of anything since.
function copy(doc: Y.Doc) {
  const made = new Y.Doc();
  Y.applyUpdate(made, Y.encodeStateAsUpdate(doc));
  return made;
}

const line = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((cells) => ({
    type: "tableRow",
    content: cells.map((text) => ({ type: "tableCell", content: [line(text)] })),
  })),
});

const lines = ({ state }: Editor) => {
  const found: { text: string; end: number }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.isTextblock) found.push({ text: node.textContent, end: pos + 1 + node.content.size });
  });
  return found;
};
const texts = (editor: Editor) => lines(editor).map(({ text }) => text);
const type = (editor: Editor, index: number, text: string) =>
  editor.view.dispatch(editor.state.tr.insertText(text, lines(editor)[index]!.end));

const cellsOf = ({ state }: Editor) => {
  const found: number[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "tableCell") found.push(pos);
  });
  return found;
};
const selectCells = (editor: Editor, from: number, to: number) => {
  const cells = cellsOf(editor);
  editor.view.dispatch(
    editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[from]!, cells[to]!)),
  );
};

const GRID = table(["a", "b"], ["c", "d"]);

const COPIES: [name: string, page: JSONContent[], make: (editor: Editor) => void, after: string][] =
  [
    [
      "a block, by its key",
      [line("same")],
      (editor) => editor.chain().setTextSelection(3).duplicateBlock().run(),
      "same same end",
    ],
    [
      "a callout, by its menu",
      [{ type: "callout", content: [line("same"), line("two")] }],
      (editor) => {
        const { actions } = blockMenuFor(editor, 0)!;
        actions.find(({ id }) => id === "duplicate")!.onAction();
      },
      "same two same two end",
    ],
    [
      "a table row",
      [GRID],
      ({ state, view }) =>
        view.dispatch(
          editTable(state, { tablePos: 0, axis: "row", index: 1 }, { kind: "duplicate" })!,
        ),
      "a b c d c d end",
    ],
    [
      "a table column",
      [GRID],
      ({ state, view }) =>
        view.dispatch(
          editTable(state, { tablePos: 0, axis: "column", index: 0 }, { kind: "duplicate" })!,
        ),
      "a a b c c d end",
    ],
    [
      "two cells pasted into four",
      [table(["x", "y", "p", "q"])],
      (editor) => {
        selectCells(editor, 0, 1);
        const slice = editor.state.selection.content();
        selectCells(editor, 0, 3);
        const event = new Event("paste") as ClipboardEvent;
        editor.view.someProp("handlePaste", (paste) => paste(editor.view, event, slice));
        expect((editor.state.selection as CellSelection).ranges).toHaveLength(4);
      },
      "x y x y end",
    ],
    [
      "a block dragged with Alt",
      [line("same")],
      ({ view }) => {
        let slice = NodeSelection.create(view.state.doc, 0).content();
        view.someProp("transformPasted", (change) => {
          slice = change(slice, view, false);
        });
        view.dispatch(view.state.tr.replaceRange(6, 6, slice));
      },
      "same same end",
    ],
  ];

it.each(COPIES)(
  "%s: both keep what two people type in them at once",
  (_name, page, make, after) => {
    const start = new Y.Doc();
    open(start).commands.setContent({ type: "doc", content: [...page, line("end")] });
    const count = after.split(" ").length;
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const mine = copy(start);
        const me = open(mine);
        make(me);
        const wanted = texts(me);
        expect(wanted.join(" ")).toBe(after);
        const theirs = copy(mine);
        const them = open(theirs);
        type(me, i, "!");
        type(them, j, "?");
        Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
        Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
        wanted[i] += "!";
        wanted[j] += "?";
        expect([i, j, texts(me)]).toEqual([i, j, wanted]);
        expect(texts(them)).toEqual(wanted);
      }
    }
  },
);
