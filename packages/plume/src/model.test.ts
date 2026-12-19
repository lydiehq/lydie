import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "@lydie/markdown";
import { Slice } from "prosemirror-model";

import { folding, preset } from "../test/open";
import { OBJECT, TextModel } from "./index";

const FIXTURES = join(import.meta.dir, "../../markdown/fixtures/ofm");

test("a nested list becomes blocks with containers, markers, runs and objects", () => {
  const doc = parse("1. first\n\n   second\n2. *x* [[Page]]\n").doc;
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
      atoms: [[2, "wikiLink"]],
    },
  ]);
});

test("every position in Lydie's fixture documents maps to a point and back", () => {
  for (const name of readdirSync(FIXTURES)) {
    const doc = parse(readFileSync(join(FIXTURES, name), "utf8")).doc;
    const model = new TextModel(doc, preset.definitions);
    const kinds = new Map(model.blocks.map((block) => [block.key, block.kind]));
    for (let pos = 0; pos <= doc.content.size; pos++) {
      const $pos = doc.resolve(pos);
      const point = model.toPoint(pos);
      if (!point) throw new Error(`${name}: no point for ${pos}`);
      // Positions between blocks, inside a table or inside inline math have no offset of
      // their own; the rest must come back exactly.
      const inObject = kinds.get(point.block) === "atom" || $pos.parent.isInline;
      if ($pos.parent.isTextblock && !inObject) {
        expect(`${name} ${model.toPos(point)}`).toBe(`${name} ${pos}`);
      }
    }
  }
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

test("folded content is left out of the blocks, and positions outside it still round-trip", () => {
  const doc = parse(
    "before\n\n> [!warning]- Folded\n> Body one\n>\n> - item\n\n> [!toggle]-\n> Line\n>\n> hidden\n\nafter\n",
  ).doc;
  const model = new TextModel(doc, folding.definitions);
  expect(
    model.blocks.map((block) => [
      block.type,
      block.text,
      block.containers.map((container) => container.type),
    ]),
  ).toEqual([
    ["paragraph", "before", []],
    ["fold", OBJECT, ["callout"]],
    ["paragraph", "Line", ["callout"]],
    ["fold", OBJECT, ["callout"]],
    ["paragraph", "after", []],
  ]);
  const [, warning, toggle] = [doc.child(0), doc.child(1), doc.child(2)];
  const warningAt = doc.child(0).nodeSize;
  const toggleAt = warningAt + warning.nodeSize;
  const hidden = [
    { from: warningAt + 1, to: warningAt + warning.nodeSize - 1, fold: model.blocks[1]!.key },
    {
      from: toggleAt + 1 + toggle.firstChild!.nodeSize,
      to: toggleAt + toggle.nodeSize - 1,
      fold: model.blocks[3]!.key,
    },
  ];
  for (let pos = 0; pos <= doc.content.size; pos++) {
    const point = model.toPoint(pos)!;
    const inside = hidden.find((range) => pos > range.from && pos < range.to);
    if (inside) expect(`${pos} ${point.block}`).toBe(`${pos} ${inside.fold}`);
    else if (doc.resolve(pos).parent.isTextblock) expect(model.toPos(point)).toBe(pos);
  }
});
