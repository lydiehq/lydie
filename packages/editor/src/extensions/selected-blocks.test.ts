// Whole blocks and cells selected while someone else changes the page, as in
// packages/plume-yjs/src/selected-blocks.test.ts.
import { afterEach, beforeAll, expect, test } from "bun:test";

import { BlockSelection } from "@lydie/plume";
import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

type Child = Y.XmlElement | string;
const element = (name: string, ...children: Child[]) => {
  const made = new Y.XmlElement(name);
  made.insert(
    0,
    children.map((child) => (typeof child === "string" ? new Y.XmlText(child) : child)),
  );
  return made;
};
const line = (text = "") => (text ? element("paragraph", text) : element("paragraph"));
const lines = (...texts: string[]) => texts.map(line);

function shared(...blocks: Y.XmlElement[]) {
  const theirs = new Y.Doc();
  const page = theirs.getXmlFragment("default");
  page.insert(0, blocks);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "theirs") Y.applyUpdate(theirs, update, "mine");
  });
  theirs.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "mine") Y.applyUpdate(mine, update, "theirs");
  });
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document: mine } }),
  });
  cleanups.push(() => editor.destroy());
  // The position in the line that says it.
  const lineAt = (text: string) => {
    let found = -1;
    editor.state.doc.descendants((node, pos) => {
      if (found < 0 && node.isTextblock && node.textContent === text) found = pos + 1;
    });
    return found;
  };
  const select = (anchor: string, head = anchor) => {
    const { doc, tr } = editor.state;
    editor.view.dispatch(
      tr.setSelection(BlockSelection.around(doc, lineAt(anchor), lineAt(head))!),
    );
  };
  const selectCells = (anchor: string, head: string) => {
    const { doc, tr } = editor.state;
    const cell = (text: string) => doc.resolve(lineAt(text)).before(-1);
    editor.view.dispatch(tr.setSelection(CellSelection.create(doc, cell(anchor), cell(head))));
  };
  // As the browser gives it: TipTap's `keyboardShortcut` makes the steps again, each moved by the ones before.
  const key = (name: string) => {
    const mod = name.startsWith("Mod-");
    const event = new KeyboardEvent("keydown", { key: name.replace("Mod-", ""), ctrlKey: mod });
    editor.view.someProp("handleKeyDown", (handle) => handle(editor.view, event));
  };
  const texts = () => {
    const all: string[] = [];
    editor.state.doc.descendants((node) => void (node.isTextblock && all.push(node.textContent)));
    return all;
  };
  const selected = () => {
    const { selection } = editor.state;
    if (selection instanceof BlockSelection) {
      const { doc } = editor.state;
      const text = (pos: number) => doc.nodeAt(pos)!.textContent;
      return ["blocks", text(selection.anchorBlock), text(selection.headBlock)];
    }
    if (selection instanceof CellSelection)
      return [
        "cells",
        ...[selection.$anchorCell, selection.$headCell].map(($c) => $c.nodeAfter!.textContent),
      ];
    const kind = selection instanceof NodeSelection ? "node" : "text";
    return [kind, selection.$anchor.parent.textContent, selection.$head.parent.textContent];
  };
  return { page, editor, select, selectCells, key, texts, selected };
}

const at = (page: Y.XmlFragment, ...path: number[]) =>
  path.reduce<Y.XmlFragment>((holder, index) => holder.get(index) as Y.XmlElement, page);
const write = (holder: Y.XmlFragment, offset: number, text: string) =>
  (holder.get(0) as unknown as Y.XmlText).insert(offset, text);

test.each([
  ["in another line", 3, "D!"],
  ["in the first of them", 1, "B!"],
  ["in the last", 2, "C!"],
] as const)("selected blocks stay so when someone types %s", (_where, index) => {
  for (const [anchor, head] of [
    ["B", "C"],
    ["C", "B"],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
    select(anchor, head);
    write(at(page, index), 1, "!");
    const now = (text: string) => (index === "ABCD".indexOf(text) ? `${text}!` : text);
    expect(selected()).toEqual(["blocks", now(anchor), now(head)]);
    key("Backspace");
    expect(texts().filter(Boolean)).toEqual(["A", now("D")]);
    expect(page.toString()).not.toMatch(/[BC]/);
  }
});

test("one selected block goes whole after someone typed elsewhere, or in it", () => {
  for (const [index, left] of [
    [0, ["A!", "C"]],
    [1, ["A", "C"]],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C"));
    select("B");
    write(at(page, index), 1, "!");
    expect(selected()[0]).toBe("blocks");
    key("Backspace");
    expect(texts()).toEqual([...left]);
  }
});

test("selected blocks someone deletes some of are what is left of them, or a caret where they were", () => {
  const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D", "E"));
  select("B", "D");
  page.delete(1, 1);
  expect(selected()).toEqual(["blocks", "C", "D"]);
  page.delete(2, 1);
  expect(selected()).toEqual(["blocks", "C", "C"]);
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "E", "E"]);
  key("Backspace");
  expect(texts()).toEqual(["AE"]);
});

test("selected items of a list, and a block in a quote, stay so", () => {
  const { page, select, selected } = shared(
    element("bulletList", ...lines("A", "B", "C").map((own) => element("listItem", own))),
    element("blockquote", ...lines("D", "E")),
    line("F"),
  );
  select("A", "B");
  write(at(page, 2), 0, "!");
  expect(selected()).toEqual(["blocks", "A", "B"]);
  page.insert(0, [line("new")]);
  expect(selected()).toEqual(["blocks", "A", "B"]);
  select("E");
  write(at(page, 2, 0), 0, "!");
  expect(selected()).toEqual(["blocks", "E", "E"]);
});

test("a selected block goes where someone moves it", () => {
  const { page, select, selected } = shared(line("top"), element("blockquote", ...lines("A", "B")));
  select("B");
  // As y-prosemirror may write it: the lines stay, and each has the other's words.
  page.doc!.transact(() => {
    for (const [index, text] of ["B", "A"].entries()) {
      const own = at(page, 1, index).get(0) as unknown as Y.XmlText;
      own.delete(0, own.length);
      own.insert(0, text);
    }
  });
  expect(selected()).toEqual(["blocks", "B", "B"]);
});

test("the line shown in an emptied quote stays selected", () => {
  const { page, select, selected } = shared(element("blockquote", line("A")), line("end"));
  at(page, 0).delete(0, 1);
  select("");
  write(at(page, 1), 0, "!");
  expect(selected()).toEqual(["blocks", "", ""]);
});

const table = () =>
  element(
    "table",
    ...[
      ["a", "b", "c"],
      ["d", "e", "f"],
      ["g", "h", "i"],
    ].map((row) => element("tableRow", ...row.map((text) => element("tableCell", line(text))))),
  );

test("selected cells stay so when someone types, and are what is left when a row goes", () => {
  for (const [from, to, left] of [
    ["d", "h", ["g", "h"]],
    ["h", "d", ["h", "g"]],
  ] as const) {
    const { page, selectCells, key, texts, selected } = shared(table(), line("end"));
    selectCells(from, to);
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 1), 0, "!");
    write(at(page, 0, 0, 0, 0), 0, "!");
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 0, 1, 1, 0), 1, "!");
    expect(selected()).toEqual(["cells", from, to]);
    at(page, 0).delete(1, 1);
    expect(selected()).toEqual(["cells", ...left]);
    key("Backspace");
    expect(texts().slice(0, 6)).toEqual(["!a", "b", "c", "", "", "i"]);
  }
});

test("a selected object or block someone deletes does not leave the next one selected", () => {
  const { page, editor, selected } = shared(
    line("A"),
    element("horizontalRule"),
    element("horizontalRule"),
    ...lines("B", "C"),
  );
  editor.commands.setNodeSelection(3);
  expect(selected()[0]).toBe("node");
  at(page, 3);
  write(at(page, 0), 1, "!");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  expect(editor.state.selection.from).toBe(4);
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "B", "B"]);
  editor.commands.setNodeSelection(5);
  expect(selected()[0]).toBe("node");
  page.delete(2, 1);
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
});

test("undo selects again the blocks it brings back", () => {
  const { select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
  select("B", "C");
  key("Backspace");
  expect(texts()).not.toContain("B");
  key("Mod-z");
  expect(texts()).toEqual(["A", "B", "C", "D"]);
  expect(selected()).toEqual(["blocks", "B", "C"]);
});
