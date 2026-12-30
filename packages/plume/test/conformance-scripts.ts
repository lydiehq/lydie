// The conformance scripts: what a person does in an editor, step by step. `conformance.ts`
// records them; every adapter replays the recording.

import { Fragment, Slice } from "prosemirror-model";
import type { Node as PMNode } from "prosemirror-model";
import { ReplaceStep, Transform } from "prosemirror-transform";
import type { Step } from "prosemirror-transform";

import type { AuthoredScript } from "./conformance";
import { INPUT } from "./input-scripts";

export type Base = Omit<AuthoredScript, "schema">;

export const BASE: Base[] = [
  {
    name: "a bullet list from '- ', Return to the next item, Return twice to leave it",
    doc: "\n",
    steps: [
      { type: "- one" },
      { key: "Enter" },
      { type: "two" },
      { key: "Enter" },
      { key: "Enter" },
      { type: "after" },
    ],
  },
  {
    name: "a numbered list from '1. ' and one that goes on from '2. '",
    doc: "\n",
    steps: [{ type: "1. one" }, { key: "Enter" }, { key: "Enter" }, { type: "2. two" }],
  },
  {
    name: "tasks from '[] ' and '[ ] '",
    doc: "\n",
    steps: [{ type: "[] buy" }, { key: "Enter" }, { key: "Enter" }, { type: "[ ] sell" }],
  },
  {
    name: "headings from '# ' and '### ', and '####### ' stays text",
    doc: "\n",
    steps: [
      { type: "# Title" },
      { key: "Enter" },
      { type: "### Small" },
      { key: "Enter" },
      { type: "####### no" },
    ],
  },
  {
    name: "a quote from '> ', and a code block from '```ts ' where Return is a newline",
    doc: "\n",
    steps: [
      { type: "> quoted" },
      { key: "Enter" },
      { key: "Enter" },
      { type: "```ts const a = 1;" },
      { key: "Enter" },
      { type: "- not a list" },
    ],
  },
  {
    name: "'--- ' at the start of a line",
    doc: "\n",
    steps: [{ type: "--- " }, { type: "x" }],
  },
  {
    name: "bold, italic, code, strike and highlight typed in Markdown",
    doc: "\n",
    steps: [{ type: "a **bold** *it* `code` ~~gone~~ ==lit== end" }],
  },
  {
    name: "Return in the middle of an item splits it, Backspace joins it back",
    doc: "- alpha\n- beta\n",
    steps: [
      { select: [0, 2] },
      { key: "Enter" },
      { key: "Backspace" },
      { select: [1, 0] },
      { key: "Backspace" },
      { key: "Backspace" },
    ],
  },
  {
    name: "Backspace in an empty item and at the start of the first item",
    doc: "- one\n- \n",
    steps: [
      { select: [1, 0] },
      { key: "Backspace" },
      { key: "Enter" },
      { key: "Enter" },
      { select: [0, 0] },
      { key: "Backspace" },
    ],
  },
  {
    name: "Tab nests an item, Shift-Tab lifts it, also in tasks",
    doc: "- one\n- two\n- three\n\ntext\n\n- [ ] a\n- [ ] b\n",
    steps: [
      { select: [1, 1] },
      { key: "Tab" },
      { select: [2, 0] },
      { key: "Tab" },
      { key: "Shift-Tab" },
      { key: "Shift-Tab" },
      { select: [5, 0] },
      { key: "Tab" },
    ],
  },
  {
    name: "marks toggled by key on a selection and switched on before typing",
    doc: "one two three\n",
    steps: [
      { select: [0, 4], to: [0, 7] },
      { key: "Mod-b" },
      { key: "Mod-i" },
      { key: "Mod-Shift-s" },
      { key: "Mod-e" },
      { select: [0, -1] },
      { key: "Mod-Shift-h" },
      { type: " lit" },
      { command: "highlight" },
      { type: " plain" },
    ],
  },
  {
    name: "Backspace over the last bold letter, then typing",
    doc: "plain **bold**\n",
    steps: [{ select: [0, -1] }, { key: "Backspace" }, { type: "x" }],
  },
  {
    name: "Backspace over a plain letter after bold, then typing",
    doc: "**bold**x\n",
    steps: [{ select: [0, -1] }, { key: "Backspace" }, { type: "y" }],
  },
  {
    name: "block types by key: Option shortcuts and Shift digits",
    doc: "line\n",
    steps: [
      { select: [0, 2] },
      { key: "Mod-Alt-1" },
      { key: "Mod-Alt-1" },
      { key: "Mod-Alt-2" },
      { key: "Mod-Alt-0" },
      { key: "Mod-Shift-8" },
      { key: "Mod-Shift-7" },
      { key: "Mod-Shift-9" },
      { key: "Mod-Shift-9" },
      { key: "Mod-Shift-b" },
      { key: "Mod-Shift-b" },
      { key: "Mod-Alt-c" },
      { key: "Mod-Alt-c" },
    ],
  },
  {
    name: "block types by command",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, 0], to: [1, 1] },
      { command: "bulletList" },
      { command: "orderedList" },
      { command: "taskList" },
      { command: "blockquote" },
      { command: "blockquote" },
      { select: [1, 0] },
      { command: "heading", args: { level: 3 } },
      { command: "heading", args: { level: 3 } },
      { command: "codeBlock" },
      { command: "paragraph" },
      { command: "horizontalRule" },
    ],
  },
  {
    name: "undo and redo by key and command, across an input rule",
    doc: "\n",
    steps: [
      { type: "- item" },
      { key: "Enter" },
      { type: "more" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
      { command: "undo" },
      { key: "Mod-y" },
      { command: "redo" },
    ],
  },
  {
    name: "typing over a selection across blocks",
    doc: "# Head\n\n- one\n- two\n\nlast\n",
    steps: [
      { select: [0, 2], to: [2, 1] },
      { type: "X" },
      { select: [1, 1], to: [-1, 2] },
      { type: "yz" },
    ],
  },
  {
    name: "pasting several lines of plain text into a paragraph, a list item and code",
    doc: "start end\n\n- item\n\n```\ncode\n```\n",
    steps: [
      { select: [0, 6] },
      { paste: "one\ntwo\n\nthree " },
      { select: [-2, -1] },
      { paste: "a\r\nb" },
      { select: [-1, 2] },
      { paste: "x\ny" },
    ],
  },
  {
    name: "pasting several lines into bold text: the caret's marks, no blank lines",
    doc: "**ab**\n",
    steps: [{ select: [0, -1] }, { paste: "x\n\n\ny\r\n" }],
  },
  {
    name: "pasting one line into bold text",
    doc: "**bold**\n",
    steps: [{ select: [0, 2] }, { paste: "in" }],
  },
  {
    name: "Shift-Return, Delete at a block's end, select all and type",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, -1] },
      { key: "Shift-Enter" },
      { type: "b" },
      { key: "Delete" },
      { key: "Mod-a" },
      { type: "all" },
    ],
  },
  {
    name: "Backspace right after an input rule takes it back, and only then",
    doc: "\n",
    steps: [
      { type: "- " },
      { key: "Backspace" },
      { key: "Backspace" },
      { key: "Backspace" },
      { type: "**b**" },
      { key: "Backspace" },
      { type: " " },
      { type: "## x" },
      { key: "Backspace" },
      { key: "Backspace" },
    ],
  },
  {
    name: "Delete at the end of an item, in an empty item and in an empty line",
    doc: "- a\n- b\n-\n- c\n\nx\n",
    steps: [
      { select: [0, -1] },
      { key: "Delete" },
      { select: [1, 0] },
      { key: "Delete" },
      { select: [-1, -1] },
      { key: "Enter" },
      { key: "Delete" },
    ],
  },
  {
    name: "a URL pasted over a selection",
    doc: "a word\n",
    steps: [{ select: [0, 2], to: [0, 6] }, { paste: "https://example.com" }],
  },
  {
    name: "a mark toggled on a partly marked selection marks all of it",
    doc: "**ab**cd ef\n",
    steps: [
      { select: [0, 0], to: [0, 4] },
      { key: "Mod-b" },
      { select: [0, 1], to: [0, 7] },
      { command: "italic" },
    ],
  },
  {
    name: "Shift-Return in a code block leaves it",
    doc: "```\nx\n```\n",
    steps: [{ select: [0, -1] }, { key: "Shift-Enter" }, { type: "y" }],
  },
  {
    name: "Return carries the line's marks to the next line, but not a link",
    doc: "**ab**\n\n[li](https://a.co)\n",
    steps: [
      { select: [0, -1] },
      { key: "Enter" },
      { type: "x" },
      { select: [-1, -1] },
      { key: "Enter" },
      { type: "y" },
    ],
  },
  {
    name: "taking a rule back also takes back the paragraph appended after it",
    doc: "\n",
    steps: [{ type: "- " }, { key: "Backspace" }],
  },
  {
    name: "undo right after a rule takes back only the rule",
    doc: "\n",
    steps: [{ type: "# " }, { key: "Mod-z" }, { type: "x" }, { key: "Mod-z" }],
  },
  {
    name: "an autocorrection in the middle of a word leaves the caret where the view put it",
    doc: "so im\n",
    steps: [
      { select: [0, -1] },
      {
        replace: [
          [0, 3],
          [0, 4],
        ],
        text: "I'",
        caret: [0, 6],
      },
      { type: " " },
    ],
  },
  {
    name: "a word corrected after the caret leaves the caret before it",
    doc: "a teh cat\n",
    steps: [
      { select: [0, 1] },
      {
        replace: [
          [0, 3],
          [0, 5],
        ],
        text: "he",
        caret: [0, 1],
      },
      { type: "n" },
    ],
  },
  {
    name: "an input rule waits for a composition to end",
    doc: "\n",
    steps: [{ compose: "# " }, { type: "x" }],
  },
];

// What the definition has that nothing above runs (`bun run coverage`).
BASE.push(
  {
    name: "marks and a link by command, on a selection and with only a caret",
    doc: "one two three\n",
    steps: [
      { command: "link", args: { href: "https://a.co" } },
      { select: [0, 4], to: [0, 7] },
      { command: "bold" },
      { command: "strike" },
      { command: "link", args: { href: "https://a.co" } },
      { command: "link", args: { href: "https://b.co" } },
      { command: "link", args: {} },
      { command: "link", args: {} },
      { command: "code" },
      { command: "code" },
    ],
  },
  {
    name: "headings and code by command: toggled, set, and a level out of range",
    doc: "one\n\n- item\n",
    steps: [
      { command: "heading", args: { level: 3 } },
      { command: "heading", args: { level: 3 } },
      { command: "setHeading", args: { level: 12 } },
      { command: "setHeading", args: { level: "2" } },
      { command: "setParagraph" },
      { command: "codeBlock" },
      { command: "paragraph" },
      { command: "setCodeBlock", args: { language: "ts" } },
      { command: "codeBlock" },
      { select: [1, 2] },
      { command: "setHeading", args: { level: 1 } },
    ],
  },
  {
    name: "a quote and list levels by command, and out again",
    doc: "- one\n- two\n\ntext\n",
    steps: [
      { select: [1, 0] },
      { command: "indent" },
      { command: "indent" },
      { command: "outdent" },
      { select: [2, 1] },
      { command: "blockquote" },
      { command: "blockquote" },
      { command: "outdent" },
    ],
  },
  {
    name: "tasks nested and lifted, by command and by Shift-Tab",
    doc: "- [ ] a\n- [x] b\n- [ ] c\n",
    steps: [
      { select: [1, 0] },
      { command: "indent" },
      { command: "outdent" },
      { command: "indent" },
      { select: [1, 1] },
      { key: "Shift-Tab" },
      { key: "Shift-Tab" },
    ],
  },
  {
    name: "an image by command, and none without an address",
    doc: "ab\n",
    steps: [
      { select: [0, 1] },
      { command: "insertImage", args: { alt: "nothing" } },
      { command: "insertImage", args: { src: "" } },
      { command: "insertImage", args: { src: "cat.png", alt: "A cat", title: "Tom" } },
      { type: "x" },
    ],
  },
  {
    name: "the whole page selected by command, and typed over",
    doc: "# Title\n\n- one\n- two\n",
    steps: [{ command: "selectAll" }, { type: "new" }],
  },
  {
    name: "Option with 3 to 6",
    doc: "line\n",
    steps: [
      { select: [0, 2] },
      { key: "Mod-Alt-3" },
      { key: "Mod-Alt-4" },
      { key: "Mod-Alt-5" },
      { key: "Mod-Alt-6" },
      { key: "Mod-Alt-6" },
      { type: "x" },
    ],
  },
  {
    name: "blocks selected by keys: grown, shrunk, moved along, left with Return, removed",
    doc: "one\n\n- a\n- b\n\ntwo\n\nthree\n",
    steps: [
      { key: "Escape" },
      { key: "Escape" },
      { key: "Shift-ArrowDown" },
      { key: "Shift-ArrowDown" },
      { key: "Shift-ArrowUp" },
      { key: "ArrowDown" },
      { key: "ArrowUp" },
      { key: "ArrowUp" },
      { key: "Enter" },
      { type: "!" },
      { key: "Escape" },
      { key: "Backspace" },
      { key: "Escape" },
      { key: "Shift-ArrowUp" },
      { key: "Delete" },
    ],
  },
  {
    name: "a divider: Return on it makes a line, Backspace after it and Delete before it remove it",
    doc: "a\n\n---\n\nb\n\n---\n\nc\n",
    steps: [
      { select: [1, 0], to: [1, 1] },
      { key: "Enter" },
      { type: "new" },
      { select: [3, 0] },
      { key: "Backspace" },
      { select: [3, 1] },
      { key: "Delete" },
    ],
  },
  {
    name: "Backspace and Delete with text selected, in one block and across two",
    doc: "one two\n\nthree\n\nfour\n",
    steps: [
      { select: [0, 3], to: [0, 7] },
      { key: "Backspace" },
      { select: [0, 1], to: [1, 2] },
      { key: "Delete" },
      { type: "x" },
    ],
  },
  {
    name: "a task's checkbox tapped ticks it, tapped again clears it",
    doc: "- [ ] buy\n- [x] sell\n",
    steps: [
      { event: "toggle", at: 0, container: 1 },
      { event: "toggle", at: 1, container: 1 },
    ],
  },
  // What the engine does that no definition says (SPEC.md, "The editor around the definition").
  {
    name: "code before the caret stops a rule, code after it does not",
    doc: "`code`\n",
    steps: [
      { select: [0, -1] },
      { type: "**a**" },
      { select: [0, 0] },
      { type: "**b**" },
      { select: [0, 0] },
      { command: "code" },
      { type: "**c**" },
    ],
  },
  {
    name: "a mark's rule over text with marks of its own keeps them",
    doc: "*a* b\n",
    steps: [{ select: [0, 0] }, { type: "**" }, { select: [0, -1] }, { type: "**" }, { type: "c" }],
  },
  {
    name: "undo by pauses: what is typed within half a second is one step",
    doc: "\n",
    steps: [
      { type: "one two" },
      { wait: 700 },
      { type: " three" },
      { wait: 700 },
      { select: [0, 0] },
      { type: "zero " },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
    ],
  },
  {
    name: "undo remembers a hundred steps and a few more",
    doc: "\n",
    steps: [
      { type: "**a** ".repeat(130) },
      { wait: 700 },
      { key: "Mod-z", times: 200 },
      { key: "Mod-Shift-z", times: 200 },
    ],
  },
);

// Insert `text` before `offset` of the block that starts with `start`, as someone else would.
const insert =
  (start: string, offset: number, text: string) =>
  (doc: PMNode): Step[] =>
    new Transform(doc).insert(startOf(doc, start) + offset, doc.type.schema.text(text)).steps;
const remove =
  (start: string, from: number, to: number) =>
  (doc: PMNode): Step[] => {
    const at = startOf(doc, start);
    return new Transform(doc).delete(at + from, at + to).steps;
  };
// The position just inside the textblock whose text starts with `start`.
function startOf(doc: PMNode, start: string): number {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.startsWith(start)) at = pos + 1;
    return at < 0;
  });
  if (at < 0) throw new Error(`no block starting "${start}"`);
  return at;
}
const paragraphAt =
  (index: number, text: string) =>
  (doc: PMNode): Step[] => {
    const { schema } = doc.type;
    let at = 0;
    for (let before = 0; before < index; before++) at += doc.child(before).nodeSize;
    const type = schema.topNodeType.contentMatch.defaultType!;
    return new Transform(doc).insert(at, type.create(null, schema.text(text))).steps;
  };

// Input methods. Each text is what one shows in place of the one before.
BASE.push(
  {
    name: "Japanese: kana, converted twice, committed inside a sentence",
    doc: "before after\n",
    steps: [
      { select: [0, 7] },
      { compose: ["k", "か", "かn", "かん", "かんj", "かんじ", "感じ", "漢字"] },
      { type: "x" },
    ],
  },
  {
    name: "Japanese: a clause of three parts, its first part converted again, in a list item",
    doc: "- one\n- \n",
    steps: [
      { select: [1, 0] },
      { compose: ["きょうはあめ", "今日は雨", "京は雨", "今日は雨", "今日は飴"] },
      { compose: ["d", "で", "でs", "です"] },
      { key: "Enter" },
    ],
  },
  {
    name: "a slow composition is one step to undo",
    doc: "a\n",
    steps: [
      { select: [0, 1] },
      { type: "b" },
      { wait: 700 },
      { composing: ["k", "か"] },
      { wait: 700 },
      { composing: ["かんじ"] },
      { wait: 700 },
      { compose: ["漢字"] },
      { wait: 700 },
      { type: "c" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
      { key: "Mod-Shift-z" },
    ],
  },
  {
    name: "Korean: syllables built from their letters, one after the other, in a heading",
    doc: "# x\n",
    steps: [
      { select: [0, 0] },
      { compose: ["ㅎ", "하", "한"] },
      { compose: ["ㄱ", "그", "글"] },
      { type: " " },
      { compose: ["ㅎ", "하", "ㅎ", ""] },
      { type: "!" },
    ],
  },
  {
    name: "Chinese: pinyin over a selected word, a candidate picked, and one given up",
    doc: "say **hello** now\n",
    steps: [
      { select: [0, 4], to: [0, 9] },
      { compose: ["n", "ni", "ni h", "ni ha", "ni hao", "你好"] },
      { compose: ["s", "sh", "shi", ""] },
      { type: "." },
    ],
  },
  {
    name: "dead keys: accents in plain and bold text and at its edge",
    doc: "caf **caf** x\n",
    steps: [
      { select: [0, 3] },
      { compose: ["´", "é"] },
      { select: [0, 8] },
      { compose: ["´", "é"] },
      { select: [0, 0] },
      { compose: ["¨", "ü"] },
    ],
  },
  {
    name: "a composition whose text a rule takes, and one in code that none does",
    doc: "a\n\n`x`\n",
    steps: [
      { select: [0, 1] },
      { type: " **" },
      { compose: ["か", "字"] },
      { type: "**" },
      { select: [1, -1] },
      { compose: ["*", "**か**"] },
    ],
  },
  {
    name: "changes from elsewhere during a composition: another block, before it, after it",
    doc: "other\n\nmine here\n\nlast\n",
    steps: [
      { select: [1, 5] },
      { composing: ["k", "か"] },
      { remote: insert("other", 0, "An") },
      { composing: ["かん"] },
      { remote: insert("mine", 0, "All ") },
      { composing: ["かんじ"] },
      { remote: insert("All mine", 16, "!") },
      { remote: paragraphAt(0, "new first") },
      { compose: ["漢字"] },
      { type: "x" },
    ],
  },
  {
    name: "text beside a composition removed by someone else",
    doc: "one two three\n",
    steps: [
      { select: [0, 8] },
      { composing: ["か"] },
      { remote: remove("one", 0, 4) },
      { composing: ["かん"] },
      { remote: remove("two", 6, 9) },
      { compose: ["感"] },
    ],
  },
  {
    name: "undo takes back what the host put in too, unless the host says not to",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, 3] },
      { type: "!" },
      { wait: 700 },
      { remote: insert("two", 0, "from the host ") },
      { key: "Mod-z" },
      { key: "Mod-Shift-z" },
      { wait: 700 },
      { remote: insert("one", 0, "kept "), undoable: false },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { key: "Mod-z" },
    ],
  },
  {
    name: "changes from elsewhere inside and around selected text, then typing over it",
    doc: "one two three\n\nfour\n",
    steps: [
      { select: [0, 4], to: [0, 7] },
      { remote: insert("one", 0, ">") },
      { remote: insert(">one", 6, "--") },
      { remote: insert(">one", 5, "(") },
      { remote: remove(">one", 6, 8) },
      { remote: insert("four", 4, "th") },
      { type: "X" },
    ],
  },
  {
    name: "changes from elsewhere between the ends of a selection over blocks",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { select: [0, 1], to: [2, 2] },
      { remote: paragraphAt(1, "between") },
      { remote: remove("one", 0, 2) },
      { remote: insert("three", 0, "~") },
      { key: "Backspace" },
    ],
  },
  {
    name: "blocks selected while someone else types in them, and adds one",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { key: "Escape" },
      { key: "Shift-ArrowDown" },
      { remote: insert("two", 3, "!") },
      { remote: paragraphAt(1, "between") },
      { remote: paragraphAt(0, "first") },
      { key: "Backspace" },
    ],
  },
  {
    name: "autocorrections: a word before the caret, in an item, a heading and a quote",
    doc: "- teh cat\n\n# teh dog\n\n> say teh\n",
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
      { select: [1, -1] },
      {
        replace: [
          [1, 0],
          [1, 3],
        ],
        text: "The",
        caret: [1, 7],
      },
      { select: [2, -1] },
      {
        replace: [
          [2, 4],
          [2, 7],
        ],
        text: "the",
        caret: [2, 7],
      },
      { type: " x" },
    ],
  },
  {
    name: "autocorrections keep the marks of the word they replace",
    doc: "a **teh** b *hte*r\n",
    steps: [
      { select: [0, 5] },
      {
        replace: [
          [0, 2],
          [0, 5],
        ],
        text: "the",
        caret: [0, 5],
      },
      { select: [0, -1] },
      {
        replace: [
          [0, 8],
          [0, 12],
        ],
        text: "other",
        caret: [0, 13],
      },
      { type: "s" },
    ],
  },
  {
    name: "punctuation a keyboard rewrites: an ellipsis, a full stop for two spaces, quotes",
    doc: "\n",
    steps: [
      { type: "so.." },
      {
        replace: [
          [0, 2],
          [0, 4],
        ],
        text: "\u2026",
        caret: [0, 3],
      },
      { type: "  " },
      {
        replace: [
          [0, 3],
          [0, 5],
        ],
        text: ". ",
        caret: [0, 5],
      },
      { type: '"' },
      {
        replace: [
          [0, 5],
          [0, 6],
        ],
        text: "\u201C",
        caret: [0, 6],
      },
      { type: "x" },
    ],
  },
  {
    name: "a word corrected after the caret, in an item, with the caret staying in its word",
    doc: "- one teh two\n",
    steps: [
      { select: [0, 2] },
      {
        replace: [
          [0, 4],
          [0, 7],
        ],
        text: "then",
        caret: [0, 2],
      },
      { type: "x" },
    ],
  },
);

// Backspace right after each kind of rule, then Backspace again: the first takes the rule back.
BASE.push(
  ...(
    [
      ["a heading's rule", "## "],
      ["a list's rule", "- "],
      ["a numbered list's rule", "3. "],
      ["a divider's rule", "---"],
      ["a divider's rule after smart dashes", "\u2014-"],
      ["a mark's rule", "a **b**"],
    ] as const
  ).map(([name, typed]): Base => ({
    name: `Backspace takes back ${name} and leaves what was typed`,
    doc: "after\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { type: typed },
      { key: "Backspace" },
      { key: "Backspace" },
      { type: "x" },
    ],
  })),
  {
    name: "a rule stays once the caret moved, more was typed or someone else typed",
    doc: "after\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { type: "## " },
      { select: [-1, 0] },
      { select: [0, 0] },
      { key: "Backspace" },
      { type: "- a" },
      { key: "Backspace" },
      { key: "Backspace" },
    ],
  },
);

const text = (value: string) => ({ type: "text", text: value });
const block = (type: string, ...content: object[]) => ({ type, content });
const line = (value = "") => block("paragraph", ...(value ? [text(value)] : []));
const list = (...items: object[][]) =>
  block("bulletList", ...items.map((item) => block("listItem", ...item)));

// The whole page replaced in one step, as a binding may do it: only a comparison of the two pages
// says what changed, and marked text stays marked where nothing did.
const page =
  (...blocks: object[]) =>
  (doc: PMNode): Step[] => {
    const content = Fragment.fromJSON(doc.type.schema, blocks);
    return [new ReplaceStep(0, doc.content.size, new Slice(content, 0, 0))];
  };
// Every word of the page marked, each on its own.
const words = (doc: PMNode) => {
  const found: { id: string; type: string; from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    for (const match of (node.text ?? "").matchAll(/\S+/g)) {
      const from = pos + match.index;
      found.push({ id: `w${found.length}`, type: "word", from, to: from + match[0].length });
    }
  });
  return found;
};
const marked = { decorate: "words", decorations: words };

BASE.push(
  {
    name: "the page replaced with one word changed deep inside: the words around it stay marked",
    doc: [
      line("one two"),
      list([line("a b c"), list([line("d e")])], [line("f g")]),
      line("end x"),
    ],
    steps: [
      marked,
      {
        remote: page(
          line("one two"),
          list([line("a b c"), list([line("d EE")])], [line("f g")]),
          line("end x"),
        ),
      },
      {
        remote: page(
          line("one two"),
          list([line("a B c"), list([line("d EE")])], [line("f g")]),
          line("end x"),
        ),
      },
      { remote: page(line("one two"), line("end x")) },
    ],
  },
  {
    name: "the page replaced with its first or last block changed, gone or new",
    doc: [line("one two"), line("mid dle"), line("end x")],
    steps: [
      marked,
      { remote: page(line("ONE two"), line("mid dle"), line("end x")) },
      { remote: page(line("ONE two"), line("mid dle"), line("end X")) },
      { remote: page(line("new"), line("ONE two"), line("mid dle"), line("end X")) },
      { remote: page(line("new"), line("ONE two"), line("mid dle"), line("end X"), line("last")) },
      { remote: page(line("ONE two"), line("mid dle"), line("end X")) },
      { remote: page(line("mid dle")) },
    ],
  },
  {
    name: "the page replaced with an empty line filled, a filled one emptied, and a line of another kind",
    doc: [line("one two"), line(), line("mid dle"), line("end x")],
    steps: [
      marked,
      { remote: page(line("one two"), line("new"), line("mid dle"), line("end x")) },
      { remote: page(line("one two"), line("new"), line(), line("end x")) },
      {
        remote: page(
          line("one two"),
          { ...block("heading", text("new")), attrs: { level: 2 } },
          line(),
          line("end x"),
        ),
      },
    ],
  },
  {
    name: "the page replaced with one emoji for another that shares half of its code",
    doc: [line("a 😀 b"), line("c 😀 d")],
    steps: [
      marked,
      // The first half is the same (D83D), then the second (DE00).
      { remote: page(line("a 😁 b"), line("c 😀 d")) },
      { remote: page(line("a 😁 b"), line("c \u{1fa00} d")) },
      { remote: page(line("a 😁 b"), line("c \u{1fa00}")) },
      { remote: page(line("😁 b"), line("c \u{1fa00}")) },
      { remote: page(line("a 😁 b"), line("c \u{1fa00}")) },
    ],
  },
  {
    name: "the page replaced with a letter more or less among the same letters",
    doc: [line("x aa y"), line("aa aa")],
    steps: [
      marked,
      { remote: page(line("x aaa y"), line("aa aa")) },
      { remote: page(line("x aaa y"), line("aa")) },
      { remote: page(line("x a y"), line("aa")) },
      { remote: page(line("x a y"), line("aa"), line("aa")) },
    ],
  },
  {
    name: "a composition ends where it is when blocks are selected or the caret goes elsewhere",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, 3] },
      { composing: ["k", "か"] },
      { select: [0, 0], to: [1, 0], blocks: true },
      { type: "x" },
      { composing: ["n", "に"] },
      { select: [0, 0] },
      { compose: ["h", "ほ"] },
      { composing: ["m"] },
      { key: "Escape" },
      { key: "Enter" },
      { type: "!" },
    ],
  },
  {
    name: "blocks selected in a list stay selected when it is made another kind, and Enter leaves them",
    doc: "- [ ] a\n- [ ] b\n- [ ] c\n\nend\n",
    steps: [
      { select: [2, 0], to: [2, 0], blocks: true },
      { command: "orderedList" },
      { key: "Enter" },
      { select: [0, 0], to: [1, 0], blocks: true },
      { command: "bulletList" },
      { key: "Enter" },
    ],
  },
  {
    name: "Return over the last items of a list with no line after them leaves a line there",
    doc: "- one\n- two\n  - three\n\n---\n",
    steps: [{ select: [1, 0], to: [2, 5] }, { key: "Enter" }, { type: "x" }],
  },
  {
    name: "Return over all the items of a list with no line after them leaves a line there",
    doc: "- [ ] one\n- [ ] two\n\n---\n",
    steps: [{ select: [0, 0], to: [1, 3] }, { key: "Enter" }, { type: "x" }],
  },
  {
    name: "Return at the start, in the middle and at the end of a ticked task: the tick stays with the first words",
    doc: "- [x] abcd\n- [x] efgh\n  - [x] below\n\nend\n",
    steps: [
      { select: [0, 0] },
      { key: "Enter" },
      { key: "Mod-z" },
      { select: [0, 2] },
      { key: "Enter" },
      { key: "Mod-z" },
      { select: [0, 4] },
      { key: "Enter" },
      { type: "x" },
      { select: [2, 0] },
      { key: "Enter" },
    ],
  },
  {
    name: "Return at the start, in the middle and at the end of a task that is not ticked",
    doc: "- [ ] abcd\n\nend\n",
    steps: [
      { select: [0, 0] },
      { key: "Enter" },
      { key: "Mod-z" },
      { select: [0, 2] },
      { key: "Enter" },
      { key: "Mod-z" },
      { select: [0, 4] },
      { key: "Enter" },
      { type: "x" },
    ],
  },
  {
    name: "an input method over selected blocks",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { select: [0, 0], to: [1, 0], blocks: true },
      { compose: ["k", "か", "課"] },
      { type: "x" },
    ],
  },
  {
    name: "commands named as what every object has are unknown",
    doc: "one\n",
    steps: [
      { command: "constructor" },
      { command: "toString", args: "x" },
      { command: "__proto__" },
      { type: "x" },
    ],
  },
  {
    name: "Return after Escape: the caret at the block's end, in a list, code and a quote too",
    doc: "one\n\n- two\n- three\n\n```\nfour\n```\n\n> five\n\nend\n",
    steps: [0, 1, 3, 4].flatMap((block): AuthoredScript["steps"] => [
      { select: [block, 0] },
      { key: "Escape" },
      { key: "Enter" },
      { type: "!" },
    ]),
  },
  {
    name: "Shift-Return after Escape: the caret at the block's end, and nothing is replaced",
    doc: "one\n\n- two\n- three\n\n```\nfour\n```\n\nend\n",
    steps: [0, 1, 3].flatMap((block): AuthoredScript["steps"] => [
      { select: [block, 0] },
      { key: "Escape" },
      { key: "Shift-Enter" },
      { type: "!" },
    ]),
  },
  {
    name: "Up and Down after Escape: the block beside is selected, and none past the first and last",
    doc: "one\n\n- two\n- three\n\nfour\n",
    steps: [
      { select: [1, 1] },
      { key: "Escape" },
      { key: "ArrowDown" },
      { key: "ArrowDown" },
      { type: "x" },
      { key: "ArrowUp" },
      { key: "ArrowUp" },
      { key: "ArrowUp" },
      { key: "Enter" },
      { type: "!" },
    ],
  },
  {
    name: "Mod-Backspace and Mod-Delete after Escape delete the block, and undo brings it back",
    doc: "one\n\n- two\n- three\n\nfour\n",
    steps: [
      { select: [1, 1] },
      { key: "Escape" },
      { key: "Mod-Backspace" },
      { key: "Mod-z" },
      { select: [0, 1] },
      { key: "Escape" },
      { key: "Mod-Delete" },
      { key: "Mod-z" },
      { select: [0, 0] },
      { key: "Escape" },
      { key: "Shift-ArrowDown" },
      { key: "Mod-Backspace" },
    ],
  },
  {
    name: "Shift-Tab on blocks of two depths leaves whole blocks selected",
    doc: "- a\n  - b\n- c\n",
    steps: [
      { select: [0, 0], to: [1, 0], blocks: true },
      { key: "Shift-Tab" },
      { key: "Backspace" },
      { type: "x" },
    ],
  },
  {
    name: "Return over all of a quote with a divider after it leaves a line in its place",
    doc: "> - ab\n>\n> xy\n\n---\n",
    steps: [{ select: [0, 0], to: [1, 2] }, { key: "Enter" }, { type: "new" }, { key: "Mod-z" }],
  },
  {
    name: "Return from a list item into a later line of the same quote",
    doc: "> - ab\n>\n> xy\n\nafter\n",
    steps: [
      { select: [0, 1], to: [1, 1] },
      { key: "Enter" },
      { type: "n" },
      { select: [0, 0], to: [1, -1] },
      { key: "Enter" },
      { type: "m" },
    ],
  },
  {
    name: "pasted attributes that say nothing have the schema's default",
    doc: "one\n",
    steps: [
      { select: [0, 3] },
      {
        fragment: [
          { type: "heading", attrs: { level: null }, content: [text("a")] },
          { type: "orderedList", attrs: { start: null }, content: [block("listItem", line("b"))] },
          {
            type: "taskList",
            content: [{ type: "taskItem", attrs: { checked: null }, content: [line("c")] }],
          },
          { type: "image", attrs: { src: null, alt: "d", title: null } },
        ],
      },
      { key: "Mod-z" },
    ],
  },
  {
    name: "pasted content cut open where it holds nothing is closed, and one lifted out is whole",
    doc: "one\n\n- two\n\nend\n",
    steps: [
      { select: [0, 1] },
      { fragment: { content: [block("blockquote")], openStart: 1, openEnd: 0 } },
      { key: "Mod-z" },
      { select: [1, 1] },
      { fragment: { content: [block("bulletList", block("listItem"))], openStart: 1, openEnd: 1 } },
      { key: "Mod-z" },
      { select: [-1, 1] },
      {
        fragment: {
          content: [block("paragraph", block("bulletList"))],
          openStart: 2,
          openEnd: 0,
        },
      },
      { type: "x" },
    ],
  },
  {
    name: "pasted content that the schema does not allow is put right",
    doc: "one\n\n\n",
    steps: [
      { select: [0, 1] },
      { fragment: [block("paragraph", line("in a line"))] },
      { select: [-1, 0] },
      { fragment: [block("bulletList", line("x"), line("y"))] },
      { fragment: [block("bulletList", block("bulletList"))] },
      { fragment: [block("blockquote", block("listItem", line("q")), text("t"))] },
      { fragment: [block("nobody", line("left"))] },
      { fragment: [{ type: "nobody" }], text: "the text" },
      { fragment: { content: [line("open")], openStart: 9, openEnd: 9 } },
      {
        fragment: [
          block("codeBlock", {
            ...text("code"),
            marks: [{ type: "bold" }, { type: "nobody" }],
          }),
        ],
      },
    ],
  },
);

BASE.push(...INPUT);

export const SCRIPTS = BASE.map((script): AuthoredScript => ({ ...script, schema: "standard" }));
