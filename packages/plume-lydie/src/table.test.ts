import { expect, test } from "bun:test";

import { parse, save } from "@lydie/markdown";
import { ReferenceView } from "@lydie/plume/testing";

import { expectInStep, open } from "../test/open";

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
