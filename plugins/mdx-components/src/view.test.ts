import { expect, test } from "bun:test";

import { getLydieSchema } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { startsLikeMdx } from "./view.ts";

test("a block starts like MDX when its whole source would, read from its start only", () => {
  const schema = getLydieSchema();
  const text = (value: string) => schema.text(value);
  const raw = (source: string) => schema.nodes.rawInline!.create({ source });
  const br = () => schema.nodes.hardBreak!.create();
  const paragraph = (...content: ProseMirrorNode[]) =>
    schema.nodes.paragraph!.create(null, content);
  const blocks: [ProseMirrorNode, boolean][] = [
    [paragraph(text("import Chart, { Tabs }")), true],
    [paragraph(text("  "), text("exp"), text("ort const a = 1")), true],
    [paragraph(br(), text("import a")), true],
    [paragraph(raw('<Card\n  title="x"\n/>')), true],
    [paragraph(text("<card>")), false],
    [paragraph(text("Important")), false],
    [paragraph(text("      "), text("      "), text("<Tip>")), true],
    [paragraph(text("export")), false],
    [paragraph(text("plain text")), false],
    [schema.nodes.rawBlock!.create({ source: "<Note>" }), true],
    [schema.nodes.heading!.create({ level: 1 }, text("<Heading")), false],
    [schema.nodes.horizontalRule!.create(), false],
  ];
  for (const [block, mdx] of blocks) {
    expect([block.toString(), startsLikeMdx(block)]).toEqual([block.toString(), mdx]);
  }
});
