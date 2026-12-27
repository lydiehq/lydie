import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "@lydie/markdown";
import { OBJECT, TextModel } from "@lydie/plume";

import { preset } from "../test/open";

const FIXTURES = join(import.meta.dir, "../../markdown/fixtures/ofm");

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

test("folded content is left out of the blocks, and positions outside it still round-trip", () => {
  const doc = parse(
    "before\n\n> [!warning]- Folded\n> Body one\n>\n> - item\n\n> [!toggle]-\n> Line\n>\n> hidden\n\nafter\n",
  ).doc;
  const model = new TextModel(doc, preset.definitions);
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
