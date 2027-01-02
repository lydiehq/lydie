import { describe, expect, test } from "bun:test";

import { Selection } from "prosemirror-state";

import { expectInStep, open } from "../test/open";
import { testSchema as schema } from "../test/schema";
import { BlockSelection, standardPreset } from "./index";

const grid = standardPreset(schema, { mac: true, tables: "grid" });

const TABLE = "| A | B |\n| --- | :-: |\n| c | d |\n\nafter\n";

function table(markdown = TABLE) {
  const opened = open(markdown, grid);
  const { session, view } = opened;
  const index = (text: string) => {
    const found = view.blocks.findIndex((block) => block.text === text);
    if (found < 0) throw new Error(`no block "${text}"`);
    return found;
  };
  const caretIn = (text: string, offset = 0) => opened.caret(index(text), offset);
  const press = (key: string) => view.send({ type: "key", key }).handled;
  // The table's cells, row by row.
  const cells = () => {
    const rows: string[][] = [];
    session.state.doc.firstChild!.forEach((row) => {
      const line: string[] = [];
      row.forEach((cell) => line.push(cell.textContent));
      rows.push(line);
    });
    return rows;
  };
  const selected = () => {
    const { from, to } = session.state.selection;
    return session.state.doc.textBetween(from, to, "|");
  };
  return { ...opened, index, caretIn, press, cells, selected };
}

describe("a table as a grid", () => {
  test("each cell's paragraph is a block inside table, row and cell containers", () => {
    const { session, view, index } = table();
    const d = view.blocks[index("d")]!;
    expect(d.containers.map((container) => [container.type, container.style])).toEqual([
      ["table", { grid: { columns: 2, widths: [null, null] } }],
      ["tableRow", { row: 1 }],
      [
        "tableCell",
        {
          cell: {
            row: 1,
            column: 1,
            rowspan: 1,
            colspan: 1,
            header: false,
            align: "center",
            width: null,
          },
        },
      ],
    ]);
    expect(view.blocks.map((block) => block.text)).toEqual(["A", "B", "c", "d", "after"]);
    expectInStep(session, view);
  });

  test("typing, marks and rules work in a cell; rules that need another block do not fire", () => {
    const { session, view, caretIn, cells } = table();
    caretIn("c", 1);
    for (const char of " **b**") view.type(char);
    expect(session.state.doc.firstChild!.child(1).child(0).firstChild!.toJSON()).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "c " },
        { type: "text", text: "b", marks: [{ type: "bold" }] },
      ],
    });
    caretIn("d");
    for (const char of "# x") view.type(char);
    expect(cells()).toEqual([
      ["A", "B"],
      ["c b", "# xd"],
    ]);
    expectInStep(session, view);
  });

  test("Tab selects the next cell's text and adds a row after the last; Shift-Tab goes back", () => {
    const { session, view, caretIn, press, cells, selected } = table();
    caretIn("A", 1);
    expect(press("Tab")).toBe(true);
    expect(selected()).toBe("B");
    press("Tab");
    expect(selected()).toBe("c");
    press("Tab");
    press("Tab");
    expect(cells()).toEqual([
      ["A", "B"],
      ["c", "d"],
      ["", ""],
    ]);
    view.type("e");
    expect(cells()[2]).toEqual(["e", ""]);
    press("Shift-Tab");
    expect(selected()).toBe("d");
    caretIn("A");
    expect(press("Shift-Tab")).toBe(false);
    expectInStep(session, view);
  });

  test("Return in a cell breaks the line, and Backspace at a cell's start joins nothing", () => {
    const { session, view, caretIn, press, cells } = table();
    caretIn("d", 1);
    press("Enter");
    view.type("e");
    expect(session.state.doc.firstChild!.child(1).child(1).toJSON()).toEqual({
      type: "tableCell",
      attrs: { colspan: 1, rowspan: 1, colwidth: null, align: "center" },
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "d" },
            { type: "hardBreak" },
            { type: "text", text: "e" },
          ],
        },
      ],
    });
    caretIn("c");
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(cells()[1]![0]).toBe("c");
    expect(session.state.doc.firstChild!.child(1).childCount).toBe(2);
    expectInStep(session, view);
  });

  test("ArrowDown on a cell's last line goes to the cell below, and out under the last row", () => {
    const { session, caretIn, press } = table();
    caretIn("B", 1);
    press("ArrowDown");
    expect(session.state.selection.$head.parent.textContent).toBe("d");
    press("ArrowDown");
    expect(session.state.selection.$head.parent.textContent).toBe("after");
  });

  test("Shift-Arrow at a cell's edge selects cells; typing clears them into the head cell", () => {
    const { session, view, caretIn, press, cells, index } = table();
    caretIn("A", 1);
    press("Shift-ArrowRight");
    press("Shift-ArrowDown");
    expect(view.selection).toEqual({
      anchor: { block: view.blocks[index("A")]!.key, offset: 0 },
      head: { block: view.blocks[index("d")]!.key, offset: 1 },
      cells: true,
    });
    view.send({
      type: "edit",
      from: view.selection!.anchor,
      to: view.selection!.head,
      text: "x",
      applied: false,
    });
    expect(cells()).toEqual([
      ["", ""],
      ["", "x"],
    ]);
    expectInStep(session, view);
  });

  test("a selection across cells selects them; Backspace empties some, all takes the table", () => {
    const { session, view, at, index, cells } = table();
    const select = (from: string, to: string) =>
      view.send({ type: "select", anchor: at(index(from), 0), head: at(index(to), 1) });
    select("A", "c");
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(cells()).toEqual([
      ["", "B"],
      ["", "d"],
    ]);
    select("B", "d");
    view.send({ type: "key", key: "Shift-ArrowLeft" });
    expect(view.selection?.cells).toBe(true);
    view.send({ type: "delete", direction: "forward", unit: "character" });
    expect(session.state.doc.firstChild!.type.name).toBe("paragraph");
    expect(view.blocks.map((block) => block.text)).toEqual(["after"]);
    expectInStep(session, view);
  });
});

test("a text selection from outside a grid table into a cell takes the whole table", () => {
  const { session, view, index } = table(
    "before\n\n| A | B |\n| --- | --- |\n| c | d |\n\nafter\n",
  );
  const point = (text: string, offset: number) => ({
    block: view.blocks[index(text)]!.key,
    offset,
  });
  view.send({ type: "select", anchor: point("before", 2), head: point("c", 1) });
  expect(view.selection).toEqual({ anchor: point("before", 2), head: point("after", 0) });
  view.send({ type: "select", anchor: point("after", 3), head: point("B", 0) });
  expect(view.selection).toEqual({ anchor: point("after", 3), head: point("before", 6) });
  view.send({
    type: "edit",
    from: view.selection!.anchor,
    to: view.selection!.head,
    text: "",
    applied: false,
  });
  expect(view.blocks.map((block) => block.text)).toEqual(["beforeer"]);
  expectInStep(session, view);
});

test("a selection over a table's edge goes past the tables that follow it, to text outside all", () => {
  const two = "| A | B |\n| --- | --- |\n| c | d |\n\n| E | F |\n| --- | --- |\n| g | h |\n";
  const { session, view, index } = table(`before\n\n${two}\nafter\n`);
  const point = (text: string, offset: number) => ({
    block: view.blocks[index(text)]!.key,
    offset,
  });
  view.send({ type: "select", anchor: point("before", 2), head: point("c", 1) });
  expect(view.selection).toEqual({ anchor: point("before", 2), head: point("after", 0) });
  view.send({ type: "select", anchor: point("after", 3), head: point("h", 0) });
  expect(view.selection).toEqual({ anchor: point("after", 3), head: point("before", 6) });
  expectInStep(session, view);
});

test("with no text beyond the tables, before the document's start, the blocks are selected", () => {
  const two = "| A | B |\n| --- | --- |\n| c | d |\n\n| E | F |\n| --- | --- |\n| g | h |\n";
  const { session, view, index } = table(`${two}\nafter\n`);
  const point = (text: string, offset: number) => ({
    block: view.blocks[index(text)]!.key,
    offset,
  });
  view.send({ type: "select", anchor: point("after", 3), head: point("g", 0) });
  expect(view.selection?.blocks).toBe(true);
  expect(session.state.selection.from).toBe(0);
  expectInStep(session, view);
});

test("selected blocks and cells are read back from their JSON", () => {
  const { session, view, index } = table();
  const { state } = session;
  const blocks = BlockSelection.create(state.doc, 0, state.doc.content.size, true);
  const second = state.doc.firstChild!.nodeSize;
  expect(blocks.toJSON()).toEqual({ type: "plumeBlocks", anchor: second, head: 0 });
  const point = (text: string, offset: number) => ({
    block: view.blocks[index(text)]!.key,
    offset,
  });
  view.send({ type: "select", anchor: point("d", 1), head: point("A", 0) });
  const cells = session.state.selection;
  // The positions before the cells: 2 is inside the table and its first row.
  expect(cells.toJSON()).toEqual({ type: "plumeCells", anchor: 19, head: 2 });
  for (const selection of [blocks, cells]) {
    const read = Selection.fromJSON(state.doc, selection.toJSON() as never);
    expect(read.eq(selection)).toBe(true);
    expect([read.from, read.to, read.ranges.length]).toEqual([
      selection.from,
      selection.to,
      selection.ranges.length,
    ]);
  }
});

test.each([
  ["lines pasted", { type: "paste", text: "x\ny" }],
  ["cells pasted", { type: "paste", html: "<table><tr><td>1<td>2<tr><td>3<td>4</table>" }],
  ["Return", { type: "split" }],
  ["Backspace", { type: "delete", direction: "backward", unit: "character" }],
] as const)(
  "over any cells of a table with a cell over several rows and columns, %s never throws",
  (_, act) => {
    const THREE = "| a | b | c |\n| --- | --- | --- |\n| d | e | f |\n| g | h | i |\n\nafter\n";
    const names = "abcdefghi".split("");
    const wrong: string[] = [];
    for (const spanning of names)
      for (const anchor of names)
        for (const head of names) {
          const { session, view, at, index } = table(THREE);
          let cell = -1;
          session.state.doc.descendants((node, pos) => {
            if (node.type.name.startsWith("table") && node.textContent === spanning) cell = pos;
          });
          const { attrs } = session.state.doc.nodeAt(cell)!;
          const { tr } = session.state;
          session.transact(tr.setNodeMarkup(cell, null, { ...attrs, colspan: 2, rowspan: 2 }));
          try {
            view.send({ type: "select", anchor: at(index(anchor), 0), head: at(index(head), 0) });
            view.send(act);
            view.type("!");
            session.state.doc.check();
          } catch (error) {
            wrong.push(`${spanning} spans, ${anchor} to ${head}: ${error}`);
          }
        }
    expect(wrong.slice(0, 5)).toEqual([]);
  },
);
