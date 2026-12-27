import type { Node as PMNode } from "prosemirror-model";
// The conformance scripts: what a person does in an editor, step by step. `conformance.ts`
// records them; every adapter replays the recording.
import { Transform } from "prosemirror-transform";

import type { DecorationSpec } from "../src/index";
import type { AuthoredScript } from "./conformance";

type Base = Omit<AuthoredScript, "schema">;

const BASE: Base[] = [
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

const TABLE = "| A | B |\n| --- | --- |\n| c | d |\n\nafter\n";

// With tables drawn as grids. Blocks: A 0, B 1, c 2, d 3, after 4.
const TABLES: Base[] = [
  {
    name: "Tab through the cells, a new row after the last, Shift-Tab back",
    doc: TABLE,
    steps: [
      { select: [0, 1] },
      { key: "Tab" },
      { key: "Tab" },
      { key: "Tab" },
      { key: "Tab" },
      { type: "e" },
      { key: "Shift-Tab" },
    ],
  },
  {
    name: "Return in a cell, and Backspace at a cell's start",
    doc: TABLE,
    steps: [
      { select: [3, 1] },
      { key: "Enter" },
      { type: "e" },
      { select: [2, 0] },
      { key: "Backspace" },
    ],
  },
  {
    name: "Shift-Arrow at a cell's edge selects cells, and typing clears them",
    doc: TABLE,
    steps: [
      { select: [0, 1] },
      { key: "Shift-ArrowRight" },
      { key: "Shift-ArrowDown" },
      { type: "x" },
    ],
  },
  {
    name: "Backspace on some cells empties them, Delete on all removes the table",
    doc: TABLE,
    steps: [
      { select: [0, 0], to: [2, 1] },
      { key: "Backspace" },
      { select: [1, 0], to: [3, 1] },
      { key: "Shift-ArrowLeft" },
      { key: "Delete" },
    ],
  },
];

// Every occurrence of `word` in the document, as a find-in-page would mark it.
function matches(word: string) {
  return (doc: PMNode): DecorationSpec[] => {
    const found: DecorationSpec[] = [];
    doc.descendants((node, pos) => {
      const text = node.text ?? "";
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
        found.push({
          id: `m${found.length}`,
          type: "match",
          from: pos + at,
          to: pos + at + word.length,
        });
      }
    });
    return found;
  };
}

// The position just inside the textblock whose text starts with `start`, plus `offset`.
function inBlock(doc: PMNode, start: string, offset = 0) {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.startsWith(start)) at = pos + 1 + offset;
    return at < 0;
  });
  if (at < 0) throw new Error(`no block starting "${start}"`);
  return at;
}

const insertText = (start: string, offset: number, text: string) => (doc: PMNode) => {
  const tr = new Transform(doc).insert(inBlock(doc, start, offset), doc.type.schema.text(text));
  return tr.steps;
};

const LYDIE: Base[] = [
  {
    name: "a closed callout shows a fold row, tapping it unfolds, the marker folds again",
    doc: "> [!note]- Closed\n> hidden line\n\nafter\n",
    steps: [
      { event: "unfold", at: 0 },
      { event: "toggle", at: 0, container: 0 },
    ],
  },
  {
    name: "a closed toggle: the arrows go past its hidden blocks, and typing lands there",
    doc: "> [!toggle]-\n> Line\n>\n> inside\n\nafter\n",
    steps: [
      { select: [0, -1] },
      { key: "ArrowDown" },
      { type: "x" },
      { select: [-1, 0] },
      { key: "ArrowUp" },
      { type: "y" },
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
  {
    name: "blocks selected with Escape and Shift-ArrowDown, duplicated, moved, removed",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { select: [0, 1] },
      { key: "Escape" },
      { key: "Shift-ArrowDown" },
      { key: "Mod-d" },
      { key: "Mod-Shift-ArrowUp" },
      { key: "ArrowDown" },
      { key: "Backspace" },
    ],
  },
  {
    name: "blocks selected by their handles, and typing over them",
    doc: "one\n\n- two\n- three\n\nfour\n",
    steps: [{ select: [0, 0], to: [2, 0], blocks: true }, { type: "x" }, { key: "Mod-z" }],
  },
  {
    name: "ArrowDown out of a code block that ends a callout stops in a new line",
    doc: "> [!note]\n> ```\n> code\n> ```\n\nafter\n",
    steps: [
      { select: [0, -1] },
      { key: "ArrowDown" },
      { type: "y" },
      { select: [0, -1] },
      { key: "ArrowDown" },
      { select: [-1, 0] },
    ],
  },
  {
    name: "decorations: find matches follow typing, a collaborator's caret stays put",
    doc: "a cat and a hat\n\nanother a\n",
    steps: [
      { decorate: "find", decorations: matches("a") },
      { select: [0, 0] },
      { type: "x" },
      {
        decorate: "presence",
        decorations: [{ id: "p", type: "caret", from: 6, to: 6, attrs: { name: "Ana" } }],
      },
      { select: [0, 3] },
      { type: "yz" },
      { select: [1, 0], to: [1, 3] },
      { key: "Backspace" },
      { decorate: "find", decorations: [] },
    ],
  },
  {
    name: "changes from elsewhere between keystrokes, in another block and in the caret's",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [0, -1] },
      { type: "!" },
      { remote: insertText("two", 0, "R") },
      { type: "?" },
      { remote: insertText("one", 0, ">") },
      { type: "z" },
      {
        remote: (doc) =>
          new Transform(doc).delete(inBlock(doc, "Rtwo") - 1, doc.content.size).steps,
      },
      { key: "Enter" },
      { type: "after" },
    ],
  },
  {
    name: "objects: a divider selected and removed, an image in a line",
    doc: "before\n\n---\n\nsee ![alt](https://a.co/i.png) here\n",
    steps: [
      { select: [1, 0] },
      { key: "Backspace" },
      { select: [1, 4], to: [1, 5] },
      { key: "Backspace" },
      { type: "x" },
    ],
  },
  {
    name: "HTML pasted: a Google Docs line into a paragraph, a list after it",
    doc: "Before after\n",
    steps: [
      { select: [0, 7] },
      {
        html: '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><span style="font-weight:700;">Bold</span><span style="font-weight:400;"> and plain </span></b>',
        text: "Bold and plain ",
      },
      { select: [0, -1] },
      { html: "<ul><li>one</li><li><em>two</em></li></ul>", text: "one\ntwo" },
    ],
  },
  {
    name: "a table as one object, a cell edited through editCell",
    doc: "| A | B |\n| --- | --- |\n| c | d |\n\nafter\n",
    steps: [
      { event: "editCell", at: 0, payload: { row: 1, column: 0, text: "new\ntext" } },
      { event: "editCell", at: 0, payload: { row: 9, column: 0, text: "none" } },
    ],
  },
  {
    name: "Mod-Alt-9 asks the host for a page, and its answer turns the line into the link",
    doc: "Plans\n\nafter\n",
    steps: [
      { select: [0, -1] },
      { key: "Mod-Alt-9" },
      { type: " soon" },
      {
        command: "respond",
        args: {
          id: "page1",
          value: {
            type: "wikiLink",
            attrs: { target: "Plans", heading: null, blockId: null, alias: null },
          },
        },
      },
    ],
  },
  {
    name: "Mod-k asks to edit a link, Mod-Enter beside a wiki link asks to open it",
    doc: "a [link](https://a.co) and [[Page]]\n",
    steps: [{ select: [0, 3] }, { key: "Mod-k" }, { select: [0, -1] }, { key: "Mod-Enter" }],
  },
];

const quote = (quote: string, prefix = "", suffix = "") => ({ quote, prefix, suffix });

const VIEW_ONLY: Base[] = [
  {
    name: "find: matches while typing the query, the next and the last, one typed anew",
    doc: "a cat\n\n- **C**at\n- dog\n\ncats\n",
    steps: [
      { find: { query: "c" } },
      { find: { query: "cat" } },
      { find: { step: 1 } },
      { find: { step: 1 } },
      { find: { step: 1 } },
      { find: { step: -1 } },
      { select: [2, -1] },
      { type: " cat" },
      { key: "Backspace" },
      { find: { close: true } },
    ],
  },
  {
    name: "find opens the fold a match is in, in the view alone, and closes it when it moves on",
    doc: "a cat\n\n> [!note]- Closed\n> hidden cat\n>\n> > [!tip]- Inner\n> > deep cat\n\n> [!toggle]-\n> Line\n>\n> cat inside\n\nafter\n",
    steps: [
      { find: { query: "cat" } },
      { find: { step: 1 } },
      { find: { step: 1 } },
      { find: { step: 1 } },
      { find: { step: 1 } },
      { find: { close: true } },
    ],
  },
  {
    name: "comments by their quote and by points, a selection of someone else, over several blocks",
    doc: "one word here\n\n- another word there\n- last\n\nend\n",
    steps: [
      {
        decorate: "threads",
        decorations: [
          { id: "t1", type: "comment", quote: quote("word", "another ") },
          { id: "t2", type: "comment", quote: quote("there last") },
          { id: "gone", type: "comment", quote: quote("nowhere") },
        ],
      },
      {
        decorate: "threads",
        decorations: (_doc, view) => [
          {
            id: "t3",
            type: "comment",
            attrs: { open: true },
            anchor: { block: view.blocks[0]!.key, offset: 4 },
            head: { block: view.blocks[1]!.key, offset: 7 },
          },
        ],
      },
      {
        decorate: "presence",
        decorations: [
          { id: "7:selection", type: "selection", from: 1, to: 9, attrs: { name: "Ana" } },
          { id: "7", type: "caret", from: 9, to: 9, attrs: { name: "Ana" } },
        ],
      },
      { select: [0, 0] },
      { type: "x" },
    ],
  },
  {
    name: "code coloured by its tokens, which typing in it moves",
    doc: "```ts\nlet a = 1;\n```\n",
    steps: [
      {
        decorate: "syntax",
        decorations: [
          { id: "0", type: "keyword", from: 1, to: 4 },
          { id: "8", type: "number", from: 9, to: 10 },
        ],
      },
      { select: [0, 5] },
      { type: "bc" },
      { key: "Enter" },
    ],
  },
  {
    name: "a placeholder on the empty line the caret is in",
    open: { placeholder: "Write something" },
    doc: "text\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { type: "#" },
      { type: " " },
      { type: "T" },
      { key: "Enter" },
      { select: [-1, 0] },
    ],
  },
];

const FOLDS: Base[] = [
  {
    name: "a callout folded around the caret: nothing it hides is typed in or deleted",
    differs:
      "the web's caret stays in the hidden text; the engine selects the callout when a key would change it",
    doc: "before\n\n> [!note]+ Open\n> inside\n\nafter\n",
    steps: [
      { select: [1, 3] },
      { event: "toggle", at: 1, container: 0 },
      { key: "Backspace" },
      { event: "unfold", at: 1 },
      { select: [1, -1] },
      { type: "!" },
    ],
  },
  {
    name: "a selection up to a fold's row covers the callout, one before it does not",
    differs: "the web has no fold row to select up to",
    doc: "before\n\n> [!note]- Closed\n> one\n>\n> two\n\nafter\n",
    steps: [{ select: [0, 3], to: [1, 0] }, { select: [0, 3], to: [1, 1] }, { type: "x" }],
  },
];

const EMBEDS: Base[] = [
  {
    name: "an embed of an image file is an image, one of a page is not",
    doc: "![[photos/Cat 1.PNG|A cat|300]]\n\n![[Plans]]\n\n![[pic.webp|right|200]]\n\nafter\n",
    steps: [
      { select: [0, 0], to: [0, 1] },
      { key: "Backspace" },
      { select: [-1, -1] },
      { key: "Enter" },
      { type: "![[dog.jpg]]" },
    ],
  },
];

const GRID: Base[] = [
  {
    name: "several lines pasted into a cell stay in it, and Tab goes on to the next",
    doc: TABLE,
    steps: [{ select: [2, 1] }, { paste: "x\ny\n\nz" }, { key: "Tab" }, { paste: "one" }],
  },
  {
    name: "a selection over a table's edge goes past the tables right after it, to the text beyond",
    differs:
      "the web keeps the selection the browser made over a table's edge; the engine widens a selection an adapter sends",
    doc: "before\n\n| A | B |\n| --- | --- |\n| c | d |\n\n| E | F |\n| --- | --- |\n| g | h |\n\nafter\n",
    steps: [{ select: [0, 2], to: [3, 1] }, { select: [-1, 3], to: [-2, 0] }, { type: "x" }],
  },
  {
    name: "a text selection from outside a grid table into a cell takes the whole table",
    differs:
      "the web keeps the selection the browser made over a table's edge; the engine widens a selection an adapter sends",
    doc: "before\n\n| A | B |\n| --- | --- |\n| c | d |\n\nafter\n",
    steps: [{ select: [0, 2], to: [3, 1] }, { select: [-1, 3], to: [2, 0] }, { type: "x" }],
  },
  {
    name: "a grid table: ArrowDown to the cell below and out under the last row, marks typed",
    doc: TABLE,
    steps: [
      { select: [0, 1] },
      { key: "ArrowDown" },
      { key: "ArrowDown" },
      { select: [3, 1] },
      { type: " **b**" },
    ],
  },
];

const text = (value: string) => ({ type: "text", text: value });
const p = (value = "") => ({ type: "paragraph", content: value ? [text(value)] : [] });
const image = {
  type: "image",
  attrs: { src: "https://a.co/i.png", alt: "Pic|300", title: null },
};
const cell = (...content: object[]) => ({ type: "tableCell", content });
const table = (...rows: object[][]) => ({
  type: "table",
  content: rows.map((content) => ({ type: "tableRow", content })),
});
const callout = (attrs: object, ...content: object[]) => ({ type: "callout", attrs, content });

// What a hosted page holds that a Markdown file's document does not: an image as a block, any
// blocks in a cell, folds as "open" and "closed".
const HOSTED: Base[] = [
  {
    name: "an image block: selected and removed, brought back, Backspace after it",
    doc: [p("one"), image, p("two")],
    steps: [
      { select: [1, 0], to: [1, 1] },
      { key: "Backspace" },
      { type: "!" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { select: [2, 0] },
      { key: "Backspace" },
    ],
  },
  {
    name: "an image block: Return on it makes a line below, typing over it replaces it",
    doc: [p("one"), image, p("two")],
    steps: [
      { select: [1, 0], to: [1, 1] },
      { key: "Enter" },
      { type: "x" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { select: [1, 0], to: [1, 1] },
      { type: "y" },
    ],
  },
  {
    name: "an image typed as Markdown becomes a block, and typing goes on after it",
    doc: [p("see"), p("last")],
    steps: [
      { select: [0, -1] },
      { type: " ![Pic](https://a.co/i.png)" },
      { type: "next" },
      { select: [-1, 0] },
      { key: "Enter" },
      { select: [-2, 0] },
      { type: "![Pic](https://a.co/i.png)" },
      { type: "alone" },
    ],
  },
  {
    name: "HTML pasted: an image inside a paragraph splits it",
    doc: [p("ab")],
    steps: [
      { select: [0, 1] },
      { html: '<p>x <img src="https://a.co/i.png" alt="Pic"> y</p>', text: "x y" },
    ],
  },
  {
    name: "folds as open and closed: a callout unfolded by its row, a toggle folded",
    doc: [
      callout({ kind: "note", title: "Closed", fold: "closed" }, p("hidden")),
      callout({ kind: "toggle", title: null, fold: "open" }, p("line"), p("inside")),
      p("after"),
    ],
    steps: [
      { event: "unfold", at: 0 },
      { event: "toggle", at: 1, container: 0 },
      { select: [1, -1] },
      { key: "Mod-Enter" },
    ],
  },
  {
    name: "Return after a link leaves the link behind",
    doc: [
      {
        type: "paragraph",
        content: [
          {
            ...text("li"),
            marks: [{ type: "link", attrs: { href: "https://a.co", title: null } }],
          },
        ],
      },
    ],
    steps: [{ select: [0, -1] }, { key: "Enter" }, { type: "y" }],
  },
  {
    name: "a table as one object: a cell of two paragraphs edited, one with an image refused",
    doc: [table([cell(p("one"), p("two")), cell(p("x"), image)]), p("after")],
    steps: [
      { event: "editCell", at: 0, payload: { row: 0, column: 0, text: "one\nthree" } },
      { event: "editCell", at: 0, payload: { row: 0, column: 1, text: "gone" } },
    ],
  },
];

const HOSTED_GRID: Base[] = [
  {
    name: "a cell of two paragraphs: Return splits, Backspace joins, the arrows leave from its edges",
    doc: [
      table([cell(p("one"), p("two")), cell(p("b"))], [cell(p("c")), cell(p("d"))]),
      p("after"),
    ],
    steps: [
      { select: [0, -1] },
      { key: "Enter" },
      { type: "new" },
      { select: [2, 0] },
      { key: "Backspace" },
      { select: [0, 1] },
      { key: "ArrowDown" },
      { select: [1, 1] },
      { key: "ArrowDown" },
      { key: "Tab" },
    ],
  },
  {
    name: "an image and a list in cells: the image removed, a list typed, cells cleared",
    doc: [table([cell(p("one"), image), cell(p())]), p("after")],
    steps: [
      { select: [1, 0], to: [1, 1] },
      { key: "Backspace" },
      { select: [1, 0] },
      { type: "- item" },
      { key: "Enter" },
      { type: "more" },
      { select: [0, 0], to: [1, 1] },
      { key: "Backspace" },
    ],
  },
];

export const SCRIPTS: AuthoredScript[] = [
  ...[...HOSTED, ...EMBEDS].map((script): AuthoredScript => ({ ...script, schema: "hosted" })),
  ...HOSTED_GRID.map((script): AuthoredScript => ({
    ...script,
    schema: "hosted",
    tables: "grid",
  })),
  ...BASE.map((script): AuthoredScript => ({ ...script, schema: "standard" })),
  ...BASE.map((script): AuthoredScript => ({ ...script, schema: "lydie" })),
  ...[...LYDIE, ...EMBEDS, ...VIEW_ONLY, ...FOLDS].map((script): AuthoredScript => ({
    ...script,
    schema: "lydie",
  })),
  ...[...TABLES, ...GRID].map((script): AuthoredScript => ({
    ...script,
    schema: "lydie",
    tables: "grid",
  })),
];
