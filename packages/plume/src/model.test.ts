import { expect, test } from "bun:test";

import { Slice } from "prosemirror-model";

import { parse } from "../test/markdown";
import { preset } from "../test/open";
import { OBJECT, TextModel } from "./index";

test("a nested list becomes blocks with containers, markers, runs and objects", () => {
  const doc = parse("1. first\n\n   second\n2. *x* ![](a.png)\n").doc;
  const blocks = new TextModel(doc, preset.definitions).blocks;
  expect(
    blocks.map((block) => ({
      text: block.text,
      containers: block.containers.map((container) => container.type),
      marker: block.containers[1]?.style.marker,
      lead: block.lead,
      runs: block.runs,
      atoms: block.atoms.map((atom) => [atom.at, atom.type]),
    })),
  ).toEqual([
    {
      text: "first",
      containers: ["orderedList", "listItem"],
      marker: { kind: "number", value: 1 },
      lead: 0,
      runs: [],
      atoms: [],
    },
    {
      text: "second",
      containers: ["orderedList", "listItem"],
      marker: { kind: "number", value: 1 },
      lead: 2,
      runs: [],
      atoms: [],
    },
    {
      text: "x \uFFFC",
      containers: ["orderedList", "listItem"],
      marker: { kind: "number", value: 2 },
      lead: 1,
      runs: [{ from: 0, to: 1, marks: [{ type: "italic" }] }],
      atoms: [[2, "image"]],
    },
  ]);
});

test("blocks a whole-document replace left alone keep their keys and objects", () => {
  const doc = parse("one\n\ntwo\n\nthree\n").doc;
  const model = new TextModel(doc, preset.definitions);
  const before = model.blocks;
  const changed = doc.type.schema.nodes.paragraph!.create(null, doc.type.schema.text("TWO"));
  // How a collaboration binding applies a remote change: everything is replaced, and nodes
  // that did not change are the same objects.
  const next = doc.replace(
    0,
    doc.content.size,
    new Slice(doc.content.replaceChild(1, changed), 0, 0),
  );
  model.update(next);
  expect(model.blocks[0]).toBe(before[0]!);
  expect(model.blocks[2]).toBe(before[2]!);
  expect(model.blocks[1]!.key).toBe(before[1]!.key);
  expect(model.blocks[1]!.text).toBe("TWO");
});
