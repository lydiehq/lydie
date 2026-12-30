import { afterEach, beforeAll, describe, expect, it } from "bun:test";

import { twinsIn } from "@lydie/plume/testing";
import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import * as Y from "yjs";

import { blockMenuFor } from "../react/block-menu";
import { defaultSlashItems } from "../slash-items";
import { moveBlocks } from "./columns";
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

const line = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
const callout: JSONContent = { type: "callout", content: [line("same"), line("two")] };
const tableOf = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((cells) => ({
    type: "tableRow",
    content: cells.map((text) => ({ type: "tableCell", content: [line(text)] })),
  })),
});
const table = tableOf(["a", "b"], ["c", "d"]);
const wide = tableOf(["x", "y", "p", "q"]);

function page(...content: JSONContent[]) {
  const doc = new Y.Doc();
  const editor = open(doc);
  editor.commands.setContent({ type: "doc", content: [...content, line("end")] });
  return { doc, editor };
}

// As prosemirror-view's drop does with what was dragged inside the page: `move` without Alt.
function drop({ view }: Editor, from: number, at: number, move: boolean) {
  const dragged = NodeSelection.create(view.state.doc, from);
  let slice = dragged.content();
  view.someProp("transformPasted", (change) => {
    slice = change(slice, view, false);
  });
  const { tr } = view.state;
  if (move) dragged.replace(tr);
  const pos = tr.mapping.map(at);
  view.dispatch(tr.replaceRangeWith(pos, pos, slice.content.firstChild!));
}

function copyAndPaste({ view }: Editor, from: number, times: number) {
  const { dom } = view.serializeForClipboard(NodeSelection.create(view.state.doc, from).content());
  for (let time = 0; time < times; time++) {
    const end = TextSelection.atEnd(view.state.doc);
    view.dispatch(view.state.tr.setSelection(end));
    view.pasteHTML(dom.innerHTML);
  }
}

const duplicateByMenu = (editor: Editor) =>
  blockMenuFor(editor, 0)!
    .actions.find(({ id }) => id === "duplicate")!
    .onAction();

const inTable =
  (axis: "row" | "column", kind: object) =>
  ({ state, view }: Editor) =>
    view.dispatch(editTable(state, { tablePos: 0, axis, index: 1 }, kind as never)!);

// Two cells pasted over the four of `wide`, which repeats them.
function pasteCellsTwice(editor: Editor) {
  const select = (from: number, to: number) => {
    const cells: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableCell") cells.push(pos);
    });
    const selection = CellSelection.create(editor.state.doc, cells[from]!, cells[to]!);
    editor.view.dispatch(editor.state.tr.setSelection(selection));
  };
  select(0, 1);
  const slice = editor.state.selection.content();
  select(0, 3);
  const event = new Event("paste") as ClipboardEvent;
  editor.view.someProp("handlePaste", (paste) => paste(editor.view, event, slice));
  expect((editor.state.selection as CellSelection).ranges).toHaveLength(4);
}

const PATHS: [name: string, content: JSONContent[], act: (editor: Editor) => void][] = [
  ["Mod-d", [callout], (editor) => editor.chain().setTextSelection(3).duplicateBlock().run()],
  ["the block menu's Duplicate", [callout], duplicateByMenu],
  ["a drag with Alt", [callout, line("x")], (editor) => drop(editor, 0, 16, false)],
  ["a drag that moves", [callout, line("x")], (editor) => drop(editor, 0, 16, true)],
  [
    "a drag onto its own place",
    [callout, line("x")],
    (editor) => {
      const { tr } = editor.state;
      const { nodeSize } = editor.state.doc.firstChild!;
      expect(moveBlocks(tr, { from: 0, to: nodeSize }, nodeSize)).toBe(false);
      drop(editor, 0, 0, false);
    },
  ],
  [
    "a move by the block handle, undone",
    [callout, line("x"), line("y")],
    (editor) => {
      const { tr, doc } = editor.state;
      const { nodeSize } = doc.firstChild!;
      expect(moveBlocks(tr, { from: 0, to: nodeSize }, nodeSize + 3)).toBe(true);
      editor.view.dispatch(tr);
      expect(twinsIn(editor.state.doc)).toEqual([]);
      editor.commands.undo();
    },
  ],
  ["copy and paste in the page", [callout], (editor) => copyAndPaste(editor, 0, 1)],
  ["the same clipboard pasted twice", [callout, line("x")], (editor) => copyAndPaste(editor, 0, 2)],
  ["a table's row duplicated", [table], inTable("row", { kind: "duplicate" })],
  ["a table's column duplicated", [table], inTable("column", { kind: "duplicate" })],
  ["a table's row added", [table], inTable("row", { kind: "insert", side: "after" })],
  ["a table's column added", [table], inTable("column", { kind: "insert", side: "after" })],
  ["two cells pasted into four", [wide], pasteCellsTwice],
  [
    "a template put in twice",
    [line("x")],
    (editor) => {
      const template = [callout, table];
      editor.commands.insertContentAt(0, template);
      editor.commands.insertContentAt(0, template);
    },
  ],
  [
    "a block deleted, brought back, deleted again and brought back",
    [callout, line("x")],
    (editor) => {
      editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.firstChild!.nodeSize));
      editor.commands.undo();
      editor.commands.redo();
      editor.commands.undo();
    },
  ],
  [
    "a duplicate undone and done again, and duplicated once more",
    [callout],
    (editor) => {
      duplicateByMenu(editor);
      editor.commands.undo();
      editor.commands.redo();
      duplicateByMenu(editor);
    },
  ],
];

describe("no block is in the page twice as one node", () => {
  it.each(PATHS)("after %s", (name, content, act) => {
    const { doc, editor } = page(...content);
    const before = JSON.stringify(editor.getJSON());
    act(editor);
    expect(twinsIn(editor.state.doc)).toEqual([]);
    expect(open(doc).getJSON()).toEqual(editor.getJSON());
    if (!/undone$|back$/.test(name)) expect(JSON.stringify(editor.getJSON())).not.toBe(before);
  });

  it.each(defaultSlashItems.map((item) => [item.title, item] as const))(
    "after / %s, twice in a row and in two lines",
    (_title, item) => {
      const { editor } = page(line("one"), line(""), line(""));
      for (const at of [1, 6, 6]) {
        editor.commands.setTextSelection(at);
        item.run(editor);
        expect(twinsIn(editor.state.doc)).toEqual([]);
      }
    },
  );
});

describe("two people who type at once in a block and its copy", () => {
  const lines = ({ state }: Editor) => {
    const found: { text: string; end: number }[] = [];
    state.doc.descendants((node, pos) => {
      if (node.isTextblock)
        found.push({ text: node.textContent, end: pos + 1 + node.content.size });
    });
    return found;
  };
  const type = (editor: Editor, index: number, text: string) =>
    editor.view.dispatch(editor.state.tr.insertText(text, lines(editor)[index]!.end));

  const COPIES: [
    name: string,
    content: JSONContent,
    copy: (editor: Editor) => void,
    after: string,
  ][] = [
    ["the block menu's Duplicate", callout, duplicateByMenu, "same two same two end"],
    [
      "a drag with Alt",
      callout,
      (editor) => drop(editor, 0, editor.state.doc.firstChild!.nodeSize, false),
      "same two same two end",
    ],
    ["a table's row duplicated", table, inTable("row", { kind: "duplicate" }), "a b c d c d end"],
    [
      "a table's column duplicated",
      table,
      inTable("column", { kind: "duplicate" }),
      "a b b c d d end",
    ],
    ["two cells pasted into four", wide, pasteCellsTwice, "x y x y end"],
  ];

  it.each(COPIES)("both keep their words after %s", (_name, content, copy, after) => {
    const count = after.split(" ").length;
    for (let i = 0; i < count; i++)
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const { doc: mine, editor: me } = page(content);
        copy(me);
        const wanted = lines(me).map(({ text }) => text);
        expect(wanted.join(" ")).toBe(after);
        const theirs = new Y.Doc();
        Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
        const them = open(theirs);
        type(me, i, "!");
        type(them, j, "?");
        Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
        Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
        wanted[i] += "!";
        wanted[j] += "?";
        expect(lines(me).map(({ text }) => text)).toEqual(wanted);
        expect(lines(them).map(({ text }) => text)).toEqual(wanted);
      }
  });
});
