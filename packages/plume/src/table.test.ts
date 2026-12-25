import { expect, test } from "bun:test";

import { parse, save } from "@lydie/markdown";
import { Schema } from "prosemirror-model";

import { expectInStep, open } from "../test/open";
import { ReferenceView } from "../test/view";
import { standardPreset } from "./preset";
import { standardSchema } from "./schema";
import { Session } from "./session";

const rows = (view: ReferenceView) =>
  (view.blocks[0]!.view as { props: { rows: string[][] } }).props.rows;

test("a cell edited on its own changes that cell alone, in one undo step", () => {
  const markdown = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
  const { session, view } = open(markdown);
  const table = view.blocks[0]!;
  const update = view.send({
    type: "event",
    key: table.key,
    name: "editCell",
    payload: { row: 1, column: 1, text: "two" },
  });
  expect(update.handled).toBe(true);
  expect(rows(view)).toEqual([
    ["A", "B"],
    ["1", "two"],
  ]);
  expect(view.blocks[0]!.key).toBe(table.key);
  expect(save({ original: parse(markdown), doc: session.state.doc.toJSON() }).source).toBe(
    "| A | B |\n| --- | --- |\n| 1 | two |\n",
  );
  expectInStep(session, view);

  view.send({ type: "command", name: "undo" });
  expect(rows(view)).toEqual([
    ["A", "B"],
    ["1", "2"],
  ]);
  expectInStep(session, view);
});

test("a cell outside the table, or a payload without text, changes nothing", () => {
  const { session, view } = open("| A | B |\n| --- | --- |\n| 1 | 2 |\n");
  const key = view.blocks[0]!.key;
  for (const payload of [
    { row: 2, column: 0, text: "x" },
    { row: 0, column: 0 },
  ]) {
    expect(view.send({ type: "event", key, name: "editCell", payload }).handled).toBe(false);
  }
  expect(rows(view)).toEqual([
    ["A", "B"],
    ["1", "2"],
  ]);
  expectInStep(session, view);
});

// TipTap's tables, whose cells hold blocks rather than one paragraph.
test("a cell that holds blocks gets one paragraph of the text, line breaks kept", () => {
  const nodes = standardSchema.spec.nodes
    .addToEnd("table", { group: "block", content: "tableRow+" })
    .addToEnd("tableRow", { content: "tableCell+" })
    .addToEnd("tableCell", { content: "block+" });
  const schema = new Schema({ nodes, marks: standardSchema.spec.marks });
  const cell = (text: string) => ({
    type: "tableCell",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const doc = {
    type: "doc",
    content: [{ type: "table", content: [{ type: "tableRow", content: [cell("a"), cell("b")] }] }],
  };
  const session = new Session({ ...standardPreset(schema), schema, doc, mac: true });
  const view = new ReferenceView(session);
  view.send({
    type: "event",
    key: view.blocks[0]!.key,
    name: "editCell",
    payload: { row: 0, column: 0, text: "one\ntwo" },
  });
  const first = session.state.doc.firstChild!.firstChild!.firstChild!;
  expect(first.childCount).toBe(1);
  expect(first.firstChild!.type.name).toBe("paragraph");
  expect(first.firstChild!.content.content.map((node) => node.type.name)).toEqual([
    "text",
    "hardBreak",
    "text",
  ]);
  expect(rows(view)).toEqual([["one\ntwo", "b"]]);
});
