// The conformance scripts: what a person does in an editor, step by step. `conformance.ts`
// records them; every adapter replays the recording.

import type { AuthoredScript } from "./conformance";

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

export const SCRIPTS = BASE.map((script): AuthoredScript => ({ ...script, schema: "standard" }));
