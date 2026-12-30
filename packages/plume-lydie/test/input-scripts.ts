// Input methods, corrections and other people's changes in what only Lydie's pages have: tables, callouts,
// toggles, columns, math and links between pages (`plume/test/input-scripts.ts` has the rest).
import { insertAt } from "@lydie/plume/testing";
import type { Base } from "@lydie/plume/testing";
import type { Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";

const TABLE = "| A | B |\n| --- | --- |\n| c | d |\n| **teh** e | f |\n\nafter\n";

// The row a cell with this text is in, deleted.
const removeRow = (text: string) => (doc: PMNode) => {
  let row: { from: number; to: number } | undefined;
  doc.descendants((node, pos) => {
    if (node.type.name === "tableRow" && node.textContent.includes(text))
      row = { from: pos, to: pos + node.nodeSize };
  });
  return new Transform(doc).delete(row!.from, row!.to).steps;
};

const unwrap = (type: string) => (doc: PMNode) => {
  let found: { node: PMNode; pos: number } | undefined;
  doc.descendants((node, pos) => {
    if (node.type.name === type) found ??= { node, pos };
  });
  const { node, pos } = found!;
  const range = doc.resolve(pos + 1).blockRange(doc.resolve(pos + node.nodeSize - 1))!;
  return new Transform(doc).lift(range, 0).steps;
};

export const LYDIE_INPUT: Base[] = [
  {
    name: "input methods in callouts, a toggle's line, columns, and beside inline math and a page link",
    doc: "> [!note] Title\n> in\n\n> [!toggle]- Line\n> hidden\n\n::::columns\n:::column\nleft\n:::\n:::column\nright\n:::\n::::\n\na $x$ [[Page]] b\n",
    steps: [
      { select: [0, 1] },
      { compose: ["か", "課"] },
      { select: [1, -1] },
      { compose: ["n", "ni", "你"] },
      { key: "Enter" },
      { compose: ["ㅎ", "하"] },
      { select: [-2, 2] },
      { compose: ["か", "かん"] },
      { select: [-2, 3] },
      { compose: ["´", "é"] },
      { select: [-2, -3] },
      { compose: ["に", "二"] },
    ],
  },
  {
    name: "someone else takes away the callout an input method composes in, and leaves its lines",
    doc: "one\n\n> [!note] Title\n> two\n>\n> three\n\nend\n",
    steps: [
      { select: [1, 3] },
      { composing: ["か"] },
      { remote: unwrap("callout") },
      { composing: ["かん"] },
      { compose: ["感"] },
      { type: "x" },
    ],
  },
  {
    name: "a page link whose name an input method writes, and one written between its brackets",
    doc: "\n",
    steps: [
      { type: "[[" },
      { compose: ["に", "にほん", "日本"] },
      { type: "]]" },
      { type: " " },
      { compose: ["「", "[[", "[[京]]"] },
      { type: "x" },
    ],
  },
  {
    name: "a heading with an emoji in a formula copied and pasted back: Markdown's signs after it become marks, the formula stays",
    doc: "## a $👧x$ b\n\nend\n",
    steps: [
      { select: [1, 0] },
      {
        html: '<h2>a <span data-type="math-inline">👧x</span> `b` **c** https://a.co d</h2>',
        text: "a 👧x `b` **c** https://a.co d",
      },
      { type: "!" },
    ],
  },
  {
    name: "a curly quote and a space at a line's start, typed and from an input method",
    doc: "\n",
    steps: [
      { type: "“" },
      { type: " " },
      { type: "a" },
      { key: "Enter" },
      { key: "Enter" },
      { compose: ["“", "“ "] },
      { type: "b" },
    ],
  },
];

export const LYDIE_CELL_INPUT: Base[] = [
  {
    name: "an input method in a cell ended by Tab, by a tap in another cell, and by Escape",
    assumed: "Tab and Escape reach the page while the text is still marked",
    doc: TABLE,
    steps: [
      { select: [2, 1] },
      { composing: ["か", "かん"] },
      { key: "Tab" },
      { type: "x" },
      { composing: ["に"] },
      { select: [5, 0] },
      { type: "y" },
      { composing: ["ほ"] },
      { key: "Escape" },
      { type: "z" },
    ],
  },
  {
    name: "someone else deletes the row an input method composes in",
    assumed: "the input method commits its text where the caret is then",
    doc: TABLE,
    steps: [
      { select: [2, 1] },
      { composing: ["か", "かん"] },
      { remote: insertAt("d", 0, "~") },
      { remote: removeRow("かん") },
      { compose: ["感"] },
      { type: "x" },
    ],
  },
  {
    name: "an input method over cells of two rows, given up, then Korean syllables in one",
    doc: TABLE,
    steps: [
      { select: [0, 0], to: [2, 1] },
      { compose: ["か", ""] },
      { compose: ["ㅎ", "하", "한"] },
      { compose: ["ㄱ", "글"] },
      { key: "Mod-z" },
    ],
  },
  {
    name: "a correction, dictation and an emoji in cells while someone else writes in the row",
    assumed: "as outside a table: each is one replacement of the words so far",
    doc: TABLE,
    steps: [
      { select: [4, 5] },
      { remote: insertAt("f", 1, "!") },
      {
        replace: [
          [4, 0],
          [4, 3],
        ],
        text: "the",
        caret: [4, 5],
      },
      { select: [5, -1] },
      {
        replace: [
          [5, 2],
          [5, 2],
        ],
        text: " meat",
        caret: [5, 7],
      },
      { remote: insertAt("f! meat", 0, "<") },
      {
        replace: [
          [5, 3],
          [5, 8],
        ],
        text: " meet at 5",
        caret: [5, 13],
      },
      { select: [3, 1] },
      {
        replace: [
          [3, 1],
          [3, 1],
        ],
        text: "👋🏽",
        caret: [3, 5],
      },
      { key: "Backspace" },
    ],
  },
];
