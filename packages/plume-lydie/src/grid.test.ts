import { expect, test } from "bun:test";

import { schema } from "@lydie/markdown";

import { expectInStep, open } from "../test/open";
import { lydiePreset } from "./index";

const grid = lydiePreset(schema, { mac: true, tables: "grid" });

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

test("ArrowDown from the last row of a table that ends a callout stops in a new line below it", () => {
  const { session, view, caretIn, press, index } = table(
    "> [!note]\n> | A | B |\n> | --- | --- |\n> | c | d |\n\nafter\n",
  );
  caretIn("A", 1);
  press("ArrowDown");
  expect(session.state.selection.$head.parent.textContent).toBe("c");
  caretIn("d", 1);
  press("ArrowDown");
  const callout = session.state.doc.firstChild!;
  expect(callout.childCount).toBe(2);
  expect(callout.lastChild!.toJSON()).toEqual({ type: "paragraph" });
  expect(session.state.selection.$head.parent).toBe(callout.lastChild!);
  // Left unused, it goes again.
  caretIn("after");
  expect(session.state.doc.firstChild!.childCount).toBe(1);
  expect(index("after")).toBeGreaterThan(0);
  expectInStep(session, view);
});
