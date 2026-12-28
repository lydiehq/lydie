// What keyboards do beyond one letter at a time: input methods, corrections, dictation, and other people's
// changes in the middle of them. `assumed` says what of the input itself nobody has seen a phone or a browser
// send; packages/plume/native/ios/README.md, "Try by hand", is the list of them for a person.
import type { Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import type { Step } from "prosemirror-transform";

import { namesOf } from "../src/names";
import type { Base } from "./conformance-scripts";

type Made = (doc: PMNode) => Step[];

// The text block that has `marker` in it, and where.
function find(doc: PMNode, marker: string) {
  let found: { node: PMNode; pos: number; at: number } | undefined;
  doc.descendants((node, pos) => {
    if (found || !node.isTextblock) return;
    const index = node.textBetween(0, node.content.size, undefined, "\uFFFC").indexOf(marker);
    if (index >= 0) found = { node, pos, at: pos + 1 + index };
  });
  if (!found) throw new Error(`No block has "${marker}"`);
  return found;
}

export const insertAt =
  (marker: string, offset: number, text: string): Made =>
  (doc) =>
    new Transform(doc).insert(find(doc, marker).at + offset, doc.type.schema.text(text)).steps;

export const removeText =
  (marker: string, from: number, to: number): Made =>
  (doc) => {
    const { at } = find(doc, marker);
    return new Transform(doc).delete(at + from, at + to).steps;
  };

export const removeBlock =
  (marker: string): Made =>
  (doc) => {
    const { node, pos } = find(doc, marker);
    return new Transform(doc).delete(pos, pos + node.nodeSize).steps;
  };

export const makeHeading =
  (marker: string): Made =>
  (doc) => {
    const { pos } = find(doc, marker);
    const heading = namesOf(doc.type.schema).type(doc.type.schema, "heading");
    return new Transform(doc).setBlockType(pos + 1, pos + 1, heading!, { level: 2 }).steps;
  };

const splitAt =
  (marker: string, offset: number): Made =>
  (doc) =>
    new Transform(doc).split(find(doc, marker).at + offset).steps;

const joinBefore =
  (marker: string): Made =>
  (doc) =>
    new Transform(doc).join(find(doc, marker).pos).steps;

const embolden =
  (marker: string): Made =>
  (doc) => {
    const { at } = find(doc, marker);
    const bold = namesOf(doc.type.schema).mark(doc.type.schema, "bold");
    return new Transform(doc).addMark(at, at + marker.length, bold!.create()).steps;
  };

const COMPOSITIONS: Base[] = [
  {
    name: "Japanese: a candidate given up for another, at a paragraph's start and at its end",
    doc: "は雨\n",
    steps: [
      { select: [0, 0] },
      { compose: ["k", "きょ", "きょう", "今日", "京", "教", "今日"] },
      { select: [0, -1] },
      { compose: ["d", "だ", "だt", "だった"] },
      { type: "。" },
    ],
  },
  {
    name: "Japanese: Return splits while the kana are still marked",
    assumed: "a Return that reaches the page before the input method has taken it",
    doc: "あ\n",
    steps: [
      { select: [0, 1] },
      { composing: ["か", "かい"] },
      { key: "Enter" },
      { compose: ["か", "会"] },
      { type: "x" },
    ],
  },
  {
    name: "Chinese: a sentence of pinyin, its first word picked while the rest stays",
    assumed: "the picked word and the pinyin after it are one marked text until the last is picked",
    doc: "ab\n",
    steps: [
      { select: [0, 1] },
      {
        compose: ["n", "ni", "ni hao", "ni hao sh", "ni hao shi jie", "你好shi jie", "你好世界"],
      },
      { type: "，" },
      { compose: ["w", "wo", "wo men", "我们"] },
      { key: "Backspace" },
    ],
  },
  {
    name: "Korean without marked text: a letter that leaves its syllable for the next",
    assumed: "the iOS keyboard takes the last syllable back and puts in another, and marks nothing",
    doc: "a\n",
    steps: [
      { select: [0, 1] },
      { type: "ㅎ" },
      {
        replace: [
          [0, 1],
          [0, 2],
        ],
        text: "하",
        caret: [0, 2],
      },
      {
        replace: [
          [0, 1],
          [0, 2],
        ],
        text: "한",
        caret: [0, 2],
      },
      {
        replace: [
          [0, 1],
          [0, 2],
        ],
        text: "하",
        caret: [0, 2],
      },
      { type: "나" },
      { type: " " },
      { key: "Mod-z" },
    ],
  },
  {
    name: "Korean with marked text: the syllable before is committed as the next begins",
    doc: "- a\n",
    steps: [
      { select: [0, 1] },
      { compose: ["ㅎ", "하", "한", "하"] },
      { compose: ["나", "날"] },
      { key: "Enter" },
      { compose: ["ㅂ", "바"] },
    ],
  },
  {
    name: "a dead key that makes no letter leaves both signs",
    doc: "ab\n",
    steps: [{ select: [0, 1] }, { compose: ["´", "´x"] }, { compose: ["^", "^"] }, { type: "o" }],
  },
  {
    name: "an input method in bold, code and link text, and at every edge of them",
    doc: "a **bold** `code` [link](https://a.co) z\n",
    steps: [2, 4, 6, 7, 9, 11, 12, 14, 16].flatMap((offset): Base["steps"] => [
      { select: [0, offset] },
      { compose: ["k", "か"] },
      { key: "Mod-z" },
    ]),
  },
  {
    name: "an input method over a range of blocks, committed, given up, and undone",
    doc: "one\n\n- two\n- three\n\nfour\n",
    steps: [
      { select: [0, 1], to: [1, 2] },
      { compose: ["k", "か", "課"] },
      { wait: 700 },
      { key: "Mod-z" },
      { select: [1, 1], to: [2, 2] },
      { compose: ["k", "か", ""] },
      { type: "x" },
    ],
  },
  {
    name: "a composition given up in place of a bold word: the word stays gone, what is typed next is bold",
    assumed: "Escape empties the marked text, and no word comes back",
    doc: "a **bold** z\n",
    steps: [
      { select: [0, 2], to: [0, 6] },
      { compose: ["に", "にほ", ""] },
      { type: "x" },
      { key: "Mod-z" },
    ],
  },
  {
    name: "a composition ended by a tap in another block, in a link, and by selecting text",
    doc: "one\n\na [link](https://a.co) z\n",
    steps: [
      { select: [0, 3] },
      { composing: ["か", "かん"] },
      { select: [1, 4] },
      { type: "x" },
      { composing: ["に"] },
      { select: [0, 0], to: [0, 2] },
      { type: "y" },
    ],
  },
  {
    name: "undo, bold and Tab while an input method composes",
    assumed: "the shortcut reaches the page while the text is still marked",
    doc: "- one\n- two\n",
    steps: [
      { select: [0, 3] },
      { type: "!" },
      { wait: 700 },
      { composing: ["か", "かん"] },
      { key: "Mod-z" },
      { type: "x" },
      { select: [1, 1] },
      { composing: ["に"] },
      { key: "Mod-b" },
      { compose: ["二"] },
      { composing: ["に"] },
      { key: "Tab" },
      { type: "." },
    ],
  },
  {
    name: "an input method in a code block and at its end, and Return after it",
    doc: "```ts\nlet a\n```\n",
    steps: [
      { select: [0, 4] },
      { compose: ["b", "变", "变量"] },
      { select: [0, -1] },
      { compose: ["*", "**"] },
      { compose: ["あ", "ア"] },
      { key: "Enter" },
      { compose: ["ㅎ", "하"] },
    ],
  },
  {
    name: "a composition that makes a list, a heading and a quote waits for its end",
    doc: "\n",
    steps: [
      { compose: ["-", "- "] },
      { compose: ["k", "か"] },
      { key: "Enter" },
      { key: "Enter" },
      { composing: ["#"] },
      { composing: ["# "] },
      { compose: ["# "] },
      { type: "x" },
    ],
  },
  {
    name: "emoji from the picker come whole and go whole: families, skin tones, flags, in bold and over text",
    assumed: "the picker inserts all of an emoji at once, and Backspace asks for one character",
    doc: "a **bc** d\n",
    steps: [
      {
        replace: [
          [0, 1],
          [0, 1],
        ],
        text: "👩‍👩‍👧‍👦",
        caret: [0, 12],
      },
      { key: "Backspace" },
      {
        replace: [
          [0, 3],
          [0, 3],
        ],
        text: "👋🏽",
        caret: [0, 7],
      },
      { type: "x" },
      { select: [0, 0], to: [0, 1] },
      {
        replace: [
          [0, 0],
          [0, 1],
        ],
        text: "🇩🇰",
        caret: [0, 4],
      },
      { key: "Backspace" },
      {
        replace: [
          [0, 0],
          [0, 0],
        ],
        text: "1️⃣❤️‍🔥",
        caret: [0, 8],
      },
      { key: "Backspace" },
      { key: "Backspace" },
      { type: "7" },
      { key: "Backspace" },
      { select: [0, 0] },
      { type: "🇩🇰" },
      { select: [0, 0] },
      { key: "Delete" },
    ],
  },
  {
    name: "dictation: words that grow and are put right, a full stop, and undo",
    assumed: "each better guess replaces the words so far, and nothing is marked",
    doc: "Note:\n",
    steps: [
      { select: [0, 5] },
      {
        replace: [
          [0, 5],
          [0, 5],
        ],
        text: " meat",
        caret: [0, 10],
      },
      {
        replace: [
          [0, 5],
          [0, 10],
        ],
        text: " meet at",
        caret: [0, 13],
      },
      {
        replace: [
          [0, 5],
          [0, 13],
        ],
        text: " Meet at five",
        caret: [0, 18],
      },
      {
        replace: [
          [0, 5],
          [0, 18],
        ],
        text: " Meet at 5.",
        caret: [0, 16],
      },
      { wait: 700 },
      {
        replace: [
          [0, 16],
          [0, 16],
        ],
        text: " Bring tea",
        caret: [0, 26],
      },
      { key: "Mod-z" },
    ],
  },
];

const MEANWHILE: Base[] = [
  {
    name: "someone else writes inside, right before and right after what an input method shows",
    assumed: "the input method goes on in the text it is given back",
    doc: "ab\n",
    steps: [
      { select: [0, 1] },
      { composing: ["か", "かん"] },
      { remote: insertAt("か", 1, "X") },
      { composing: ["かんじ"] },
      { remote: insertAt("かんじ", 0, "<") },
      { remote: insertAt("かんじ", 3, ">") },
      { composing: ["感じ"] },
      { compose: ["漢字"] },
      { type: "x" },
    ],
  },
  {
    name: "someone else deletes some of what an input method shows, then all of it",
    assumed: "the input method sends its whole text again",
    doc: "ab\n",
    steps: [
      { select: [0, 1] },
      { composing: ["かんじ"] },
      { remote: removeText("かんじ", 1, 2) },
      { composing: ["かんじを"] },
      { remote: removeText("かんじを", 0, 4) },
      { compose: ["漢字"] },
      { type: "x" },
    ],
  },
  {
    name: "someone else deletes the block an input method composes in",
    assumed: "the input method commits its text where the caret is then",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { select: [1, 3] },
      { composing: ["か", "かん"] },
      { remote: removeBlock("two") },
      { compose: ["感"] },
      { type: "x" },
      { key: "Mod-z" },
    ],
  },
  {
    name: "someone else makes the line an input method composes in a heading",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [1, 1] },
      { composing: ["か"] },
      { remote: makeHeading("か") },
      { composing: ["かん"] },
      { compose: ["感"] },
      { type: "x" },
    ],
  },
  {
    name: "someone else splits the line an input method composes in, before and after its text",
    doc: "one two\n",
    steps: [
      { select: [0, 4] },
      { composing: ["か"] },
      { remote: splitAt("か", 1) },
      { composing: ["かん"] },
      { remote: splitAt("one", 3) },
      { compose: ["感"] },
      { type: "x" },
    ],
  },
  {
    name: "someone else writes in the line between a word and its correction, and in the word",
    assumed: "the keyboard corrects the word where it now is",
    doc: "a\n\nb\n",
    steps: [
      { select: [0, 1] },
      { type: " teh" },
      { remote: insertAt("a teh", 0, "new ") },
      {
        replace: [
          [0, 6],
          [0, 9],
        ],
        text: "the",
        caret: [0, 9],
      },
      { type: " adn" },
      { remote: insertAt("adn", 1, "X") },
      {
        replace: [
          [0, 10],
          [0, 14],
        ],
        text: "and",
        caret: [0, 13],
      },
      { type: " " },
      { remote: insertAt("b", 1, "!") },
      { key: "Mod-z" },
    ],
  },
  {
    name: "someone else writes, deletes and marks right at the caret, and typing goes on",
    doc: "one two\n",
    steps: [
      { select: [0, 3] },
      { remote: insertAt("one", 3, "+") },
      { type: "x" },
      { remote: removeText("one+x", 2, 5) },
      { type: "y" },
      { remote: embolden("ony") },
      { type: "z" },
      { remote: removeText("onyz", 0, 4) },
      { type: "A" },
    ],
  },
  {
    name: "someone else splits and joins the line the caret is in",
    doc: "one\n\ntwo three\n",
    steps: [
      { select: [1, 5] },
      { remote: splitAt("two", 4) },
      { type: "x" },
      { remote: splitAt("txhree", 3) },
      { type: "y" },
      { remote: joinBefore("two") },
      { select: [0, 5] },
      { remote: splitAt("onetwo", 5) },
      { type: "z" },
    ],
  },
  {
    name: "someone else deletes the line the caret is in, and the lines a selection is over",
    doc: "one\n\ntwo\n\nthree\n\nfour\n",
    steps: [
      { select: [1, 2] },
      { remote: removeBlock("two") },
      { type: "x" },
      { select: [0, 1], to: [1, 3] },
      { remote: removeBlock("three") },
      { type: "y" },
    ],
  },
  {
    name: "undo after someone else wrote in the word that was typed, and deleted its line",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, 3] },
      { type: " more" },
      { remote: insertAt("more", 2, "XX"), undoable: false },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
      { wait: 700 },
      { select: [1, 3] },
      { type: "!" },
      { remote: removeBlock("two!"), undoable: false },
      { key: "Mod-z" },
    ],
  },
];

const CORRECTIONS: Base[] = [
  {
    name: "a word corrected as the space comes, after the space, and when the caret is a word on",
    assumed: "keyboards other than Apple's put the space in first",
    doc: "\n",
    steps: [
      { type: "teh" },
      {
        replace: [
          [0, 0],
          [0, 3],
        ],
        text: "the",
        caret: [0, 3],
      },
      { type: " adn " },
      {
        replace: [
          [0, 4],
          [0, 7],
        ],
        text: "and",
        caret: [0, 8],
      },
      { type: "recieve it" },
      {
        replace: [
          [0, 8],
          [0, 15],
        ],
        text: "receive",
        caret: [0, 18],
      },
      { type: "." },
    ],
  },
  {
    name: "a correction across the edge of bold, of code and of a link",
    doc: "**te**h x\n\nt`eh` x\n\n[te](https://a.co)h x\n",
    steps: [0, 1, 2].flatMap((block): Base["steps"] => [
      { select: [block, 3] },
      {
        replace: [
          [block, 0],
          [block, 3],
        ],
        text: "the",
        caret: [block, 3],
      },
      { type: "m" },
    ]),
  },
  {
    name: "a correction taken back: Backspace over the space, then the word as it was typed",
    assumed:
      "the bubble puts the first word back in place of the corrected one, then the space again",
    doc: "a\n",
    steps: [
      { select: [0, 1] },
      { type: " hte" },
      {
        replace: [
          [0, 2],
          [0, 5],
        ],
        text: "the",
        caret: [0, 5],
      },
      { type: " " },
      { key: "Backspace" },
      {
        replace: [
          [0, 2],
          [0, 5],
        ],
        text: "hte",
        caret: [0, 5],
      },
      { type: " x" },
    ],
  },
  {
    name: "undo after a correction: the letters typed around it go with it",
    doc: "a\n",
    steps: [
      { select: [0, 1] },
      { type: " teh" },
      { wait: 700 },
      {
        replace: [
          [0, 2],
          [0, 5],
        ],
        text: "the",
        caret: [0, 5],
      },
      { type: " x" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
    ],
  },
  {
    name: "smart dashes and quotes as an iPhone makes them, and the dashes that make a divider",
    doc: "\n",
    steps: [
      { type: "a -" },
      { key: "Backspace" },
      { type: "—" },
      { type: " “b” it’s" },
      { key: "Enter" },
      { type: "-" },
      { key: "Backspace" },
      { type: "—" },
      { type: "- " },
      { type: "x" },
    ],
  },
  {
    name: "two spaces to a full stop, a capital after it, and a lone i",
    doc: "\n",
    steps: [
      { type: "So " },
      {
        replace: [
          [0, 2],
          [0, 3],
        ],
        text: ".",
        caret: [0, 3],
      },
      { type: " Then i" },
      {
        replace: [
          [0, 9],
          [0, 10],
        ],
        text: "I",
        caret: [0, 10],
      },
      { type: " " },
      {
        replace: [
          [0, 10],
          [0, 11],
        ],
        text: ".",
        caret: [0, 11],
      },
      { type: " " },
    ],
  },
  {
    name: "a text replacement expands: to words, to an address and to what Markdown reads",
    assumed: "the expansion replaces the shortcut before the space comes",
    doc: "\n",
    steps: [
      { type: "omw" },
      {
        replace: [
          [0, 0],
          [0, 3],
        ],
        text: "On my way!",
        caret: [0, 10],
      },
      { type: " @@" },
      {
        replace: [
          [0, 11],
          [0, 13],
        ],
        text: "me@a.co",
        caret: [0, 18],
      },
      { type: " " },
      { key: "Enter" },
      { type: "h2" },
      {
        replace: [
          [1, 0],
          [1, 2],
        ],
        text: "##",
        caret: [1, 2],
      },
      { type: " x" },
      { key: "Enter" },
      { type: "bb" },
      {
        replace: [
          [2, 0],
          [2, 2],
        ],
        text: "**b**",
        caret: [2, 5],
      },
      { type: " " },
    ],
  },
  {
    name: "corrections in a code block, in inline code and in a link's text are taken as any other",
    doc: "```ts\nlte x\n```\n\na `lte` b\n\n[teh page](https://a.co) z\n",
    steps: [
      { select: [0, 3] },
      {
        replace: [
          [0, 0],
          [0, 3],
        ],
        text: "let",
        caret: [0, 3],
      },
      { type: ";" },
      { select: [1, 5] },
      {
        replace: [
          [1, 2],
          [1, 5],
        ],
        text: "let",
        caret: [1, 5],
      },
      { type: ";" },
      { select: [2, 3] },
      {
        replace: [
          [2, 0],
          [2, 3],
        ],
        text: "the",
        caret: [2, 3],
      },
      { type: "n" },
    ],
  },
  {
    name: "a correction to a word that ends a block, before Return, and in the item after",
    assumed: "Return corrects the word first, as a space does",
    doc: "- teh\n",
    steps: [
      { select: [0, 3] },
      {
        replace: [
          [0, 0],
          [0, 3],
        ],
        text: "the",
        caret: [0, 3],
      },
      { key: "Enter" },
      { type: "adn" },
      {
        replace: [
          [1, 0],
          [1, 3],
        ],
        text: "and",
        caret: [1, 3],
      },
      { key: "Enter" },
      { key: "Enter" },
      { type: "x" },
    ],
  },
];

export const INPUT: Base[] = [...COMPOSITIONS, ...MEANWHILE, ...CORRECTIONS];
