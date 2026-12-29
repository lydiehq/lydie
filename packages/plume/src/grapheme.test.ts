import { expect, test } from "bun:test";

import { TextSelection } from "prosemirror-state";

import { open } from "../test/open";
import { characterEnd, characterStart, isInsideCharacter } from "./grapheme";

const PARTS = [
  "a",
  " ",
  "\n",
  "é",
  "e",
  "\u0301",
  "\u3099",
  "か",
  "漢",
  "👧",
  "👩",
  "❤",
  "\uFE0F",
  "\u20E3",
  "1",
  "#",
  "\u200D",
  "🏽",
  "👋",
  "🇩",
  "🇰",
  "\u1112",
  "\u1161",
  "\u11ab",
  "한",
  "하",
  "न",
  "ि",
  "🏴",
  "\u{E0067}",
  "\u{E007F}",
  "™",
  "©",
];

test("the edges of characters are where Unicode has them", () => {
  const segments = new Intl.Segmenter("en", { granularity: "grapheme" });
  let seed = 5;
  const random = (below: number) => (seed = (seed * 1664525 + 1013904223) >>> 0) % below;
  for (let round = 0; round < 30_000; round++) {
    const text = Array.from({ length: 1 + random(6) }, () => PARTS[random(PARTS.length)]).join("");
    const edges = new Set([text.length]);
    for (const { index } of segments.segment(text)) edges.add(index);
    for (let at = 0; at <= text.length; at++) {
      expect([text, at, isInsideCharacter(text, at)]).toEqual([text, at, !edges.has(at)]);
      expect(edges.has(characterEnd(text, at))).toBe(true);
      expect(edges.has(characterStart(text, at))).toBe(true);
    }
  }
});

test("an object in the text is no part of the character after it", () => {
  expect(isInsideCharacter("\uFFFC\u0301", 1)).toBe(false);
});

test("a caret or a selection a view gives inside an emoji is behind it, and a find takes no part of one", () => {
  const { session, view, at, caret } = open("a👧b 👩‍👧 c👧\n");
  caret(0, 2);
  expect(view.selection!.head.offset).toBe(3);
  view.type("x");
  expect(view.blocks[0]!.text).toBe("a👧xb 👩‍👧 c👧");
  view.send({ type: "select", anchor: at(0, 0), head: at(0, 9) });
  expect(view.selection!.head.offset).toBe(11);
  session.find({ query: "👧" });
  const found = view.blocks[0]!.decorations!.map(({ from }) => from);
  expect(found).toEqual([1, 13]);
});

// As the binding does after an undo whose text was there already: the page stays, and the caret is put back.
test("a caret put inside an emoji from elsewhere is behind it, also when the page did not change", () => {
  const family = "👩‍👧";
  for (let within = 1; within < family.length; within++) {
    const { session } = open(`a${family}b\n`);
    const { state } = session;
    session.transact(state.tr.setSelection(TextSelection.create(state.doc, 2 + within)));
    expect(session.state.selection.head).toBe(2 + family.length);
  }
});
