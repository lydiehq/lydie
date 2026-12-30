import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { importDoc } from "./normalize";
import { parse } from "./parse";
import { save } from "./save";
import { saveChanges } from "./save-changes";
import type { BlockReplacement } from "./save-changes";

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

const FIXTURES = join(import.meta.dir, "..", "fixtures", "ofm");

// The first text in a block, changed: typing somewhere in it.
function edited(block: Json, word: string): Json {
  const copy = structuredClone(block);
  const visit = (node: Json): boolean => {
    if (node.type === "text" && node.text) {
      node.text = `${node.text.slice(0, 1)}${word}${node.text.slice(1)}`;
      return true;
    }
    return (node.content ?? []).some(visit);
  };
  if (!visit(copy)) return { type: "paragraph", content: [{ type: "text", text: word }] };
  return copy;
}

const NEW: Json[] = [
  { type: "paragraph", content: [{ type: "text", text: "A new line with **stars**" }] },
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "New heading" }] },
  { type: "paragraph" },
  {
    type: "bulletList",
    content: [
      {
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: "item" }] }],
      },
    ],
  },
  { type: "horizontalRule" },
];

// A phone saving only what changed must write exactly what saving the whole document writes:
// every round, from the same text, both ways, over every fixture, a few saves in a row.
test("saving the changed blocks writes what saving the whole edited document writes", () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % below;
  };
  for (const name of readdirSync(FIXTURES)) {
    const opened = parse(readFileSync(join(FIXTURES, name), "utf8"));
    let whole = opened;
    let partial = opened;
    let doc = opened.doc;
    let blocks = (opened.doc.toJSON() as Json).content ?? [];
    for (let round = 0; round < 12; round++) {
      // A few separate replacements, in order, in this round's document.
      const replacements: BlockReplacement[] = [];
      let at = 0;
      for (let edit = 0; edit < 1 + random(3) && at <= blocks.length; edit++) {
        const from = at + random(Math.max(1, blocks.length - at + 1));
        if (from > blocks.length) break;
        // Put a block in, change one, take one or two out, or replace one with another.
        const kind = from < blocks.length ? random(4) : 0;
        const to =
          kind === 0 ? from : Math.min(blocks.length, from + 1 + (kind === 2 ? random(2) : 0));
        const nodes =
          kind === 1
            ? [edited(blocks[from]!, ["x", " y ", "*", "#"][random(4)]!)]
            : kind === 2
              ? []
              : [NEW[random(NEW.length)]!];
        replacements.push({ from, to, nodes });
        at = to + 1;
      }
      const next = [...blocks];
      for (const { from, to, nodes } of [...replacements].reverse()) {
        next.splice(from, to - from, ...(nodes as Json[]));
      }
      const fromChanges = saveChanges({ original: partial, doc, replacements });
      const fromWhole = save({ original: whole, doc: { type: "doc", content: next } });
      expect({ name, round, source: fromChanges.source, verified: fromChanges.verified }).toEqual({
        name,
        round,
        source: fromWhole.source,
        verified: fromWhole.verified,
      });
      expect(fromChanges.doc.toJSON()).toEqual(importDoc({ type: "doc", content: next }).toJSON());
      blocks = next;
      doc = fromChanges.doc;
      partial = fromChanges.parse;
      whole = fromWhole.parse;
    }
  }
});
