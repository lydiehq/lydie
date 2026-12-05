// Synced blocks are plain embeds of a whole page (`![[Path/Title]]`, or an id where a title cannot
// be part of a path): turning blocks into one, and unsyncing it again, must touch only those lines.
import { describe, expect, test } from "bun:test";

import type { Node } from "prosemirror-model";

import { parse } from "./parse";
import { save } from "./save";
import { schema } from "./schema";

const PAGE = [
  "---",
  "status:  draft",
  "---",
  "",
  "Intro  with *odd*   spacing",
  "",
  "## Checklist",
  "",
  "- [ ] Water plants",
  "- [x] Feed cat",
  "",
  "Outro",
  "",
].join("\n");

function blocks(doc: Node): Node[] {
  const out: Node[] = [];
  doc.forEach((child) => out.push(child));
  return out;
}

describe("synced block embeds", () => {
  for (const target of [
    "Weekly/Checklist",
    "Checklist 1",
    "01a24678-b44a-71db-ae22-2b345c9a2915",
  ]) {
    test(`![[${target}]] reads as an embed and saves back byte for byte`, () => {
      const source = `Before\n\n![[${target}]]\n\nAfter\n`;
      const parsed = parse(source);
      const embed = blocks(parsed.doc)[1]!;
      expect(embed.type.name).toBe("embed");
      expect(embed.attrs).toMatchObject({ target, heading: null, blockId: null, alias: null });
      expect(save({ original: parsed, doc: parsed.doc }).source).toBe(source);
    });
  }

  test("turning blocks into one replaces only their lines, and unsyncing puts them back", () => {
    const original = parse(PAGE);
    const all = blocks(original.doc);
    // The heading and the task list become the embed.
    const turned = schema.nodes.doc.create(null, [
      all[0]!,
      schema.nodes.embed.create({ target: "Checklist" }),
      all[3]!,
    ]);
    const synced = save({ original, doc: turned });
    expect(synced.verified).toBe(true);
    expect(synced.source).toBe(
      "---\nstatus:  draft\n---\n\nIntro  with *odd*   spacing\n\n![[Checklist]]\n\nOutro\n",
    );

    // Unsync: the content the synced page holds goes back in place of the embed.
    const content = blocks(parse("## Checklist\n\n- [ ] Water plants\n- [x] Feed cat\n").doc);
    const back = blocks(synced.parse.doc);
    const unsynced = save({
      original: synced.parse,
      doc: schema.nodes.doc.create(null, [back[0]!, ...content, back[2]!]),
    });
    expect(unsynced.verified).toBe(true);
    expect(unsynced.source).toBe(PAGE);
  });
});
