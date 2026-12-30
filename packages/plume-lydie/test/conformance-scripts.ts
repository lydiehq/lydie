// The conformance scripts on Lydie's schemas, besides the standard ones: what a person does in an
// editor, step by step (`@lydie/plume/testing` records them).
import type { DecorationSpec } from "@lydie/plume";
import { BASE } from "@lydie/plume/testing";
import type { AuthoredScript, Base } from "@lydie/plume/testing";
import type { Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";

import { LYDIE_CELL_INPUT, LYDIE_INPUT } from "./input-scripts";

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
    name: "a callout closed by a command keeps the caret, and nothing it hides is typed in or deleted",
    differs:
      "the web's caret stays in the hidden text; the engine selects the callout when a key would change it",
    doc: "before\n\n> [!note]+ Open\n> inside\n\nafter\n",
    steps: [
      { select: [1, 3] },
      { command: "setFold", args: { pos: 8, open: false } },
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
    name: "lines pasted over selected cells are paragraphs where a cell holds several",
    doc: [table([cell(p("a")), cell(p("b"))], [cell(p("c")), cell(p("d"))]), p("after")],
    steps: [{ select: [0, 0], to: [3, 1] }, { paste: "x\ny" }, { key: "Mod-z" }],
  },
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

// What Lydie's definition has that nothing above runs (`bun run coverage`).
const TOGGLES =
  "> [!toggle]-\n> Closed\n>\n> hidden\n\n> [!toggle]+\n> Open\n>\n> shown\n\nafter\n";
const link = (target: string) => ({
  type: "wikiLink",
  attrs: { target, heading: null, blockId: null, alias: null },
});

const MORE: Base[] = [
  {
    name: "every block Lydie has, as it is drawn",
    doc: [
      "a $x^2$ and a note[^1] and <br> [[Page#Part|it]]",
      "$$\ny = 1\n$$",
      "[^1]: The note",
      ":::tip\ninside\n:::",
      ':::::columns\n:::column{width="40%"}\nleft\n:::\n\n:::column\nright\n:::\n:::::',
      "<div>raw</div>",
      "> [!warning] Careful\n> now",
      "![[Page]]",
    ].join("\n\n"),
    steps: [{ select: [-1, 0] }],
  },
  {
    name: "Turn into: a line through every kind and back",
    doc: "one *two*\n\nafter\n",
    steps: [
      "heading1",
      "heading2",
      "heading3",
      "bulletList",
      "orderedList",
      "taskList",
      "toggle",
      "toggleHeading1",
      "toggleHeading2",
      "toggleHeading3",
      "callout",
      "blockquote",
      "codeBlock",
      "paragraph",
      "paragraph",
      "nothing",
    ].map((type, index) => ({ command: "turnInto", args: index % 2 ? { type } : type })),
  },
  {
    name: "Turn into: several blocks at once, one item out of a list, and a toggle with its content",
    doc: "one\n\ntwo\n\n- a\n- b\n  - c\n- d\n\n> [!toggle]-\n> Line\n>\n> under\n",
    steps: [
      { select: [1, 1] },
      { command: "turnInto", args: { type: "callout", range: { from: 0, to: 5 } } },
      { select: [0, 1], to: [1, 1] },
      { command: "turnInto", args: "taskList" },
      { select: [3, 0] },
      { command: "turnInto", args: "blockquote" },
      { select: [-3, 0] },
      { command: "turnInto", args: "heading2" },
      { command: "turnInto", args: { type: "toggle", range: { from: 0, to: 60 } } },
    ],
  },
  {
    name: "Text from inside nested lists, and a toggle made and undone by key and command",
    doc: "- a\n  - b\n\n> [!note]+ Title\n> inside\n",
    steps: [
      { select: [1, 1] },
      { command: "turnIntoText" },
      { key: "Mod-Alt-7" },
      { key: "Mod-Alt-7" },
      { command: "toggleFoldableCallout" },
      { command: "toggleFoldableCallout" },
      { key: "Mod-Alt-8" },
      { key: "Mod-Alt-0" },
      { select: [2, 0] },
      { key: "Mod-Alt-7" },
    ],
  },
  {
    name: "all folds closed and opened at once, by key and command",
    doc: TOGGLES,
    steps: [
      { key: "Mod-Alt-t" },
      { command: "toggleAllCallouts" },
      { command: "toggleAllCallouts" },
    ],
  },
  {
    name: "blocks duplicated and moved by command and by key, an item with what is under it",
    doc: "one\n\n- a\n  - b\n- c\n\ntwo\n",
    steps: [
      { select: [1, 1] },
      { command: "moveBlock", args: { direction: "down" } },
      { command: "moveBlock", args: "down" },
      { key: "Mod-Shift-ArrowUp" },
      { key: "Mod-Shift-ArrowDown" },
      { command: "duplicateBlock" },
    ],
  },
  {
    name: "Mod-Enter by command: a selected link, a task, a link beside, a fold, nothing",
    doc: "see [[Page]] x\n\n- [ ] a [[Page]]\n\n> [!toggle]+\n> Line\n>\n> under\n\nplain\n",
    steps: [
      { select: [0, 5] },
      { command: "activateBlock" },
      { select: [1, -1] },
      { command: "activateBlock" },
      { key: "Mod-Enter" },
      { select: [3, 1] },
      { command: "activateBlock" },
      { key: "Mod-Enter" },
      { select: [-1, 1] },
      { command: "activateBlock" },
      { key: "Mod-Enter" },
    ],
  },
  {
    name: "commands by position: a line at a callout's end, blocks up to one, a fold opened",
    doc: "> [!note]- T\n> ```\n> code\n> ```\n\none\n\ntwo\n\nthree\n",
    steps: [
      { command: "setFold", args: { pos: 0, open: true } },
      { command: "setFold", args: { pos: 1, open: true } },
      { command: "lineAt", args: { pos: 7 } },
      { type: "x" },
      { command: "extendBlocks", args: { pos: 20 } },
      { select: [2, 0] },
      { key: "Escape" },
      { command: "extendBlocks", args: { pos: 21 } },
      { command: "setFold", args: { pos: 0, open: false } },
    ],
  },
  {
    name: "a callout by command: made with a kind, a title and a fold, changed, left",
    doc: "one\n\ntwo\n",
    steps: [
      { command: "callout", args: { kind: "tip", title: "T", fold: "closed" } },
      { command: "setFold", args: { pos: 0, open: true } },
      { command: "callout", args: { kind: "tip" } },
      { command: "callout", args: "warning" },
      { command: "unsetCallout" },
      { command: "unsetCallout" },
      { select: [1, 0] },
      { command: "setCallout" },
      { command: "setCallout", args: { kind: "danger" } },
    ],
  },
  {
    name: "pages by command: a line into one, one at the caret, an answer that says no",
    doc: "# Plans\n\nsee  here\n",
    steps: [
      { command: "turnIntoPage" },
      { command: "turnIntoPage" },
      { select: [1, 4] },
      { command: "insertSubPage", args: { title: "New" } },
      { command: "insertSubPage", args: "Third" },
      { command: "respond", args: { id: "page2", value: link("New") } },
      { command: "respond", args: { id: "page1", value: link("Plans") } },
      { command: "respond", args: { id: "page3", value: null } },
      { command: "respond", args: { id: "page3", value: link("late") } },
    ],
  },
  {
    name: "links, embeds, math and notes by command",
    doc: "ab\n\ny = 1\n",
    steps: [
      { select: [1, 0] },
      { command: "mathBlock" },
      { select: [0, 1] },
      { command: "insertWikiLink", args: "Page#Part|name" },
      { command: "insertWikiLink", args: { target: "A#b", alias: "c" } },
      { command: "insertWikiLink", args: {} },
      { command: "insertMathInline", args: "x^2" },
      { command: "insertMathInline", args: {} },
      { command: "insertFootnoteReference", args: { label: "1" } },
      { command: "insertFootnoteReference" },
      { select: [0, -1] },
      { command: "insertEmbed", args: { target: "Page#^b1" } },
    ],
  },
  {
    name: "several embeds inserted at once land in order, the caret after the last, one undo for all",
    doc: "one\n\n---\n\n- item\n",
    steps: [
      { select: [0, 1], to: [0, 2] },
      { command: "insertEmbeds", args: { targets: ["1.jpg", "", "a#2.jpg", "3.jpg"] } },
      { wait: 700 },
      { type: "x" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { select: [-1, 2] },
      { command: "insertEmbeds", args: { targets: ["4.jpg", "5.jpg"] } },
      { command: "insertEmbeds", args: { targets: ["6.jpg"] } },
      { command: "insertEmbeds", args: { targets: [] } },
      { command: "insertEmbeds" },
    ],
  },
  {
    name: "an embed inserted twice in a row is two, and what follows stays",
    doc: "one two\n\n---\n",
    steps: [
      { select: [0, 3] },
      { command: "insertEmbed", args: "A" },
      { command: "insertEmbed", args: "B" },
      { select: [0, 0] },
      { command: "insertEmbed", args: "C" },
      { select: [-1, 0] },
      { type: "end" },
      { command: "insertEmbed", args: "D" },
      { command: "insertEmbed", args: "E" },
      { type: "x" },
    ],
  },
  {
    name: "Return over all of a callout with a divider after it leaves a line in its place",
    doc: "> [!note]\n> - ab\n>\n> xy\n\n---\n",
    steps: [{ select: [1, 2], to: [0, 0] }, { key: "Enter" }, { type: "new" }, { key: "Mod-z" }],
  },
  {
    name: "Markdown's marks pasted as text become marks, and undo takes all of it back",
    doc: "\nend\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { paste: "**b** _i_ ~~s~~ ==h== `c` a**b**c *x *y" },
      { type: "!" },
      { key: "Mod-z" },
      { key: "Mod-z" },
      { paste: "**a *b* c**\n`**d**`" },
      { type: "e" },
    ],
  },
  {
    name: "addresses pasted as text become links, but nothing that only looks like one",
    doc: "see it\n",
    steps: [
      { select: [0, 4], to: [0, 4] },
      { paste: "https://a.co/x_y_z. (www.b.co) c.co/d?e=1 me@f.co" },
      { select: [0, 0] },
      { paste: "node.js 1.2.3 e.g. this javascript:alert(1) " },
      { select: [0, 0], to: [0, 4] },
      { paste: "g.co" },
      { select: [0, 0] },
      { paste: "h.co:80/x " },
    ],
  },
  {
    name: "what is pasted into code or copied in the editor keeps its characters",
    doc: "```\nx\n```\n\nend\n",
    steps: [
      { select: [0, 1] },
      { paste: "**b** https://a.co" },
      { select: [1, 0] },
      { fragment: { content: [p("**b** a.co ")], openStart: 1, openEnd: 1 } },
      { html: '<p data-pm-slice="1 1 []">_i_ </p>', text: "_i_" },
      { html: "<p>_i_ <b>and</b> c.co </p>", text: "_i_ and c.co" },
    ],
  },
  {
    name: "typing after Escape selected the block",
    doc: "one\n\ntwo\n",
    steps: [{ select: [0, 1] }, { key: "Escape" }, { type: "x" }, { type: "y" }],
  },
  {
    name: "addresses typed, ended by a space or by Return",
    doc: "\nend\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { type: "see a.co " },
      { type: "https://b.co" },
      { key: "Enter" },
      { type: "me@c.co " },
      { type: "https://d.co/e. " },
    ],
  },
  {
    name: "addresses typed: what the web refuses, brackets, and code",
    doc: "\n`x` y\n\n```\nz\n```\n\nend\n",
    steps: [
      { select: [0, 0] },
      { type: "node.js a.co. (b.co) [c.co] a,d.co 1.2.3.4 localhost:3000 j.co:80/x e.co/f?g=1 " },
      { select: [0, 1] },
      { type: "h.co " },
      { select: [1, -1] },
      { type: "i.co " },
    ],
  },
  {
    name: "an address linked as it is typed is part of the typing: undo, Backspace, a line break",
    doc: "\nend\n",
    steps: [
      { key: "Enter" },
      { select: [0, 0] },
      { type: "a.co " },
      { key: "Backspace" },
      { type: " " },
      { key: "Mod-z" },
      { type: "b.co" },
      { key: "Shift-Enter" },
      { type: "c.co and" },
      { select: [0, -4] },
      { key: "Enter" },
    ],
  },
  {
    name: "a space typed at the end of a link is not in it",
    doc: "see [it](https://a.co)\n",
    steps: [{ select: [0, -1] }, { type: "x y" }, { select: [0, 5] }, { type: " " }],
  },
  {
    name: "a callout closed around the caret: past one that is closed, and a toggle",
    doc: "> [!note]+ A\n> one\n\n> [!tip]- B\n> two\n\n> [!toggle]+\n> line\n>\n> under\n\nend\n",
    steps: [
      { select: [0, 1] },
      { event: "toggle", at: 0, container: 0 },
      { type: "x" },
      { select: [3, 2] },
      { event: "toggle", at: 2, container: 0 },
      { type: "y" },
    ],
  },
  {
    name: "one block selected by its handle or by Escape: letters do nothing, Delete removes it",
    doc: "one\n\ntwo\n\nthree\n",
    steps: [
      { select: [1, 0], to: [1, 0], blocks: true },
      { type: "ab" },
      { compose: ["k", "か"] },
      { key: "Delete" },
      { select: [0, 1] },
      { key: "Escape" },
      { compose: "é" },
      { key: "Backspace" },
      { select: [0, 0] },
      { type: "z" },
    ],
  },
  {
    name: "HTML pasted: spaces at the edges of a phrase, of a line, and of the clipboard's fragment",
    doc: "ab\n",
    steps: [
      { select: [0, 1] },
      { html: "<b>x</b> <i>y </i>", text: "x y " },
      { html: "<p>z </p>\n", text: "z" },
      {
        html: "<html>\n<body>\n<!--StartFragment--><b>w</b><!--EndFragment-->\n</body>\n</html>",
        text: "w",
      },
      { html: "<b>u</b>\n", text: "u " },
    ],
  },
  {
    name: "Return after Escape in a table: the caret at the end of its last cell",
    doc: "| A | B |\n| --- | --- |\n| c | d |\n\nend\n",
    tables: "grid",
    steps: [{ select: [0, 1] }, { key: "Escape" }, { key: "Enter" }, { type: "!" }],
  },
  {
    name: "a table selected by Escape: letters and an input method do nothing, the keys are a block's",
    doc: "one\n\n| A | B |\n| --- | --- |\n| c | d |\n\nend\n",
    tables: "grid",
    steps: [
      { select: [1, 1] },
      { key: "Escape" },
      { type: "x" },
      { compose: ["k", "か"] },
      { key: "Shift-ArrowDown" },
      { key: "ArrowUp" },
      { key: "ArrowDown" },
      { key: "ArrowDown" },
      { key: "ArrowUp" },
      { key: "Shift-Enter" },
      { type: "!" },
      { key: "Escape" },
      { key: "Tab" },
      { key: "Escape" },
      { key: "Mod-Backspace" },
      { key: "Mod-z" },
      { key: "Escape" },
      { key: "Mod-Delete" },
    ],
  },
  {
    name: "Return after Escape on a toggle goes to its line, on a closed callout does nothing",
    doc: "> [!toggle]-\n> line\n>\n> under\n\n> [!note]- T\n> hidden\n\nend\n",
    steps: [
      { select: [0, 1] },
      { key: "Escape" },
      { key: "Enter" },
      { type: "!" },
      { select: [2, 0], to: [2, 0], blocks: true },
      { key: "Enter" },
      { type: "x" },
    ],
  },
  {
    name: "a position that is nowhere in the document, or where no line can be, is refused",
    doc: "> [!note]- T\n> one\n\ntwo\n",
    steps: [
      { command: "setFold", args: { pos: 99, open: true } },
      { command: "setFold", args: { pos: -1, open: true } },
      { command: "setFold", args: { pos: 0.5, open: true } },
      { command: "lineAt", args: { pos: 99 } },
      { command: "lineAt", args: { pos: 2 } },
      { select: [-1, 0], to: [-1, 0], blocks: true },
      { command: "extendBlocks", args: { pos: 99 } },
      { command: "turnInto", args: { type: "heading1", range: { from: 0, to: 99 } } },
      { command: "setFold", args: { pos: 0, open: true } },
    ],
  },
  {
    name: "HTML pasted: a table whole, items without their list, lines loose in a list",
    doc: "one\n",
    steps: [
      { select: [0, 1] },
      { html: "<table><tr><td>x</td><td>y</td></tr></table>", text: "x y" },
      { key: "Mod-z" },
      { html: "<li>x</li><li>y</li>", text: "x y" },
      { key: "Mod-z" },
      { html: "<ul><p>x</p><p>y</p><li>z</li></ul>", text: "x y z" },
    ],
  },
  {
    name: "a directive, columns and a table by command",
    doc: "one\n\ntwo\n\n\n",
    steps: [
      { command: "directive", args: "tip" },
      { select: [1, 0] },
      { command: "insertColumns", args: 9 },
      { type: "in" },
      { select: [-1, 0] },
      { command: "insertColumns", args: { count: 2 } },
      { select: [1, 0] },
      { command: "insertTable", args: { rows: 2, columns: 2, header: false } },
      { command: "insertTable" },
    ],
  },
  {
    name: "a link asked about by command, from the caret in it and from a selection",
    doc: "a [link](https://a.co) b\n",
    steps: [
      { select: [0, 0] },
      { command: "editLink" },
      { select: [0, 4] },
      { command: "editLink" },
      { select: [0, 0], to: [0, 1] },
      { command: "editLink" },
    ],
  },
  {
    name: "Return in a toggle's line: closed, open, at its start, and empty",
    doc: TOGGLES,
    steps: [
      { select: [0, 3] },
      { key: "Enter" },
      { key: "Enter" },
      { select: [0, 0] },
      { key: "Enter" },
      { select: [-3, -1] },
      { key: "Enter" },
      { type: "x" },
    ],
  },
  {
    name: "Backspace at a toggle's line, and after a toggle and a callout",
    doc: `${TOGGLES}\n> [!note] T\n> in\n\nlast\n`,
    steps: [
      { select: [4, 0] },
      { key: "Backspace" },
      { select: [-1, 0] },
      { key: "Backspace" },
      { select: [0, 0] },
      { key: "Backspace" },
    ],
  },
  {
    name: "Delete at the edges of toggles and callouts",
    doc: `before\n\n${TOGGLES}\n> [!note] T\n> in\n\nlast\n`,
    steps: [
      { select: [1, -1] },
      { key: "Delete" },
      { select: [0, -1] },
      { key: "Delete" },
      { select: [-2, -1] },
      { key: "Delete" },
    ],
  },
  {
    name: "Tab takes blocks into the toggle above, Shift-Tab out of it, by key and command",
    doc: `${TOGGLES}\n- item\n`,
    steps: [
      { select: [4, 1] },
      { key: "Tab" },
      { key: "Shift-Tab" },
      { command: "indent" },
      { command: "outdent" },
      { select: [-1, 0] },
      { key: "Tab" },
    ],
  },
  {
    name: "Tab and Shift-Tab with blocks selected: items nest and lift, a line is left as it is",
    doc: "- a\n- b\n- c\n\ntext\n",
    steps: [
      { select: [1, 0], to: [2, 1], blocks: true },
      { key: "Tab" },
      { key: "Shift-Tab" },
      { select: [3, 0], to: [3, 1], blocks: true },
      { key: "Tab" },
      { key: "Shift-Tab" },
    ],
  },
  {
    name: "items out of nested lists: by command, and Shift-Tab where a tab would go",
    doc: "- a\n  - b\n    - c\n\ntext\n",
    steps: [
      { select: [2, 1] },
      { command: "outdent" },
      { command: "outdent" },
      { command: "indent" },
      { select: [1, 1] },
      { key: "Shift-Tab" },
      { select: [-1, 2] },
      { key: "Tab" },
      { key: "Shift-Tab" },
      { key: "Shift-Tab" },
    ],
  },
  {
    name: "the arrows across a closed toggle's hidden blocks: right, left and up",
    doc: TOGGLES,
    steps: [
      { select: [0, -1] },
      { key: "ArrowRight" },
      { key: "ArrowLeft" },
      { select: [2, 0] },
      { key: "ArrowUp" },
      { key: "ArrowRight" },
      { type: "x" },
    ],
  },
  {
    name: "a caret in a toggle that is closed around it goes to the line",
    doc: TOGGLES,
    steps: [
      { select: [3, 2] },
      { event: "toggle", at: 2, container: 0 },
      { type: "x" },
      { event: "unfold", at: 1 },
      { select: [1, 1] },
      { key: "Mod-Enter" },
    ],
  },
  {
    name: "a line below a callout's last block, by ArrowRight and ArrowDown, gone when left empty",
    doc: "> [!note] T\n> ```\n> code\n> ```\n\nafter\n",
    steps: [
      { select: [0, -1] },
      { key: "ArrowRight" },
      { select: [-1, 0] },
      { select: [0, -1] },
      { key: "ArrowDown" },
      { type: "kept" },
      { select: [-1, 0] },
    ],
  },
  {
    name: "out of a code block: three Returns, ArrowUp at the page's start, Backspace when empty",
    doc: "```\na\n```\n",
    steps: [
      { select: [0, 1] },
      { key: "Enter" },
      { key: "Enter" },
      { key: "Enter" },
      { select: [0, 0] },
      { key: "ArrowUp" },
      { type: "``` " },
      { select: [1, 1] },
      { select: [0, 0] },
      { key: "Backspace" },
      { select: [1, 0] },
      { key: "Backspace" },
    ],
  },
  {
    name: "Backspace in a quote's second block and after a quote",
    doc: "> a\n>\n> b\n\nc\n",
    steps: [
      { select: [2, 0] },
      { key: "Backspace" },
      { select: [1, 0] },
      { key: "Backspace" },
      { key: "Backspace" },
    ],
  },
  {
    name: "Delete before a nested list whose items have more under them",
    doc: "- a\n  - b\n    - c\n  - d\n- e\n",
    steps: [{ select: [0, 1] }, { key: "Delete" }, { key: "Delete" }],
  },
  {
    name: "a table from the lines beside it: selected by Backspace and Delete",
    doc: "a\n\n| A |\n| --- |\n| b |\n\nc\n",
    steps: [
      { select: [2, 0] },
      { key: "Backspace" },
      { select: [0, 1] },
      { key: "Delete" },
      { key: "Delete" },
    ],
  },
  {
    name: "Option with 4 to 6 on a divider does nothing, and types nothing",
    doc: "a\n\n---\n\nb\n",
    steps: [
      { select: [1, 0], to: [1, 1] },
      { key: "Mod-Alt-4" },
      { key: "Mod-Alt-5" },
      { key: "Mod-Alt-6" },
    ],
  },
  {
    name: "Mod-a: the block's text first, then the page",
    doc: "one\n\ntwo\n",
    steps: [{ select: [0, 1] }, { key: "Mod-a" }, { key: "Mod-a" }, { type: "x" }],
  },
  {
    name: "block rules: quotation mark, tildes, math, footnote, directive",
    doc: "\n",
    steps: [
      { type: "\u201C q" },
      { key: "Enter" },
      { key: "Enter" },
      { type: "~~~ts code" },
      { key: "ArrowDown" },
      { type: "$$ x" },
      { key: "ArrowDown" },
      { type: "[^1]: note" },
      { key: "Enter" },
      { key: "Enter" },
      { type: ":::tip in" },
    ],
  },
  {
    name: "a callout typed on a line, in a quote, and with a fold",
    doc: "\n",
    steps: [{ type: "[!TIP] one" }, { key: "Enter" }, { key: "Enter" }, { type: "> [!note]- two" }],
  },
  {
    name: "a callout made closed is open in the view while the caret is in it",
    doc: "\nafter\n",
    steps: [
      { select: [0, 0] },
      { key: "Enter" },
      { select: [0, 0] },
      { type: "[!note]- one" },
      { key: "Enter" },
      { type: "two" },
      { select: [-1, 0] },
      { event: "unfold", at: 0 },
      { select: [0, 1] },
      { event: "toggle", at: 0, container: 0 },
    ],
  },
  {
    name: "a callout made closed: its marker closes it around the caret, Return twice leaves it",
    doc: "\n",
    steps: [
      { type: "> [!tip]- a" },
      { event: "toggle", at: 0, container: 0 },
      { event: "unfold", at: 0 },
      { select: [-1, 0] },
      { type: "[!tip]- b" },
      { key: "Enter" },
      { key: "Enter" },
      { type: "out" },
    ],
  },
  {
    name: "marks typed with underscores and one tilde",
    doc: "\n",
    steps: [{ type: "__b__ _i_ ~s~ snake_case_name" }],
  },
  {
    name: "links, math and notes typed in a line, and an address linked by the space after it",
    doc: "\n",
    steps: [
      { type: "see [[Page#Part|it]] $x^2$ costs $5 or $6 now[^1] " },
      { type: "at www.a.co/b, or https://c.de. " },
      { type: "`www.d.co ` " },
    ],
  },
  {
    name: "a mark typed around math takes it in",
    doc: "a $x$ b\n",
    steps: [{ select: [0, 2] }, { type: "**" }, { select: [0, -1] }, { type: "**" }, { type: "c" }],
  },
  {
    name: "a heading pasted into an item's line, and into a line of its own",
    doc: "- \n\n\n",
    steps: [
      { select: [0, 0] },
      { html: "<h2>Title</h2>", text: "Title" },
      { select: [-1, 0] },
      { html: "<h2>Title</h2>", text: "Title" },
    ],
  },
];

const ELSEWHERE: Base[] = [
  {
    name: "a composition in a callout while someone else writes in it and folds another",
    doc: "> [!note] T\n> one\n>\n> two\n\n> [!tip]+ U\n> x\n\nend\n",
    steps: [
      { select: [1, 3] },
      { composing: ["か"] },
      { remote: insertText("one", 3, "!") },
      { composing: ["かん"] },
      { remote: (doc) => new Transform(doc).setNodeAttribute(foldable(doc), "fold", "-").steps },
      { compose: ["感"] },
      { type: "." },
    ],
  },
  {
    name: "the block a composition is in moved into a quote by someone else",
    doc: "one\n\ntwo\n",
    steps: [
      { select: [1, 3] },
      { composing: ["か"] },
      {
        remote: (doc) => {
          const $two = doc.resolve(inBlock(doc, "two"));
          const range = $two.blockRange()!;
          return new Transform(doc).wrap(range, [{ type: doc.type.schema.nodes.blockquote! }])
            .steps;
        },
      },
      { compose: ["感"] },
      { type: "." },
    ],
  },
];

// Where the last container that folds starts.
function foldable(doc: PMNode): number {
  let at = 0;
  doc.forEach((node, pos) => {
    if (node.attrs.fold) at = pos;
  });
  return at;
}

const UNEVEN = [
  table([cell(p("a")), cell(p("b")), cell(p("c"))], [cell(p("d"))], [cell(p("e")), cell(p("f"))]),
  p("after"),
];
const cellsOf = (...rows: string[][]) => ({
  content: [table(...rows.map((row) => row.map((value) => cell(p(value)))))],
  openStart: 1,
  openEnd: 1,
});

// Blocks: a to i 0 to 8, after 9.
const NINE = "| a | b | c |\n| --- | --- | --- |\n| d | e | f |\n| g | h | i |\n\nafter\n";
// The key with every cell selected, both ways, with some, and with the last ones.
type Place = [block: number, offset: number];
const ON_CELLS: [Place, Place][] = [
  [
    [0, 0],
    [8, 1],
  ],
  [
    [8, 1],
    [0, 0],
  ],
  [
    [0, 0],
    [4, 1],
  ],
  [
    [4, 1],
    [0, 0],
  ],
  [
    [7, 0],
    [8, 1],
  ],
];
const onCells = (key: string, ranges = ON_CELLS): Base["steps"] =>
  ranges.flatMap(([select, to]): Base["steps"] => [{ select, to }, { key }]);

const GRID_KEYS: Base[] = [
  {
    name: "cells pasted into a table with short rows, which get their missing cells",
    doc: UNEVEN,
    steps: [
      { select: [4, 0] },
      { fragment: cellsOf(["1", "2"], ["3", "4"]) },
      { key: "Mod-z" },
      { select: [3, 0] },
      { fragment: cellsOf(["1"], ["2", "3", "4"]) },
      { key: "Mod-z" },
      { select: [0, 0], to: [3, 0] },
      { fragment: cellsOf(["1", "2"]) },
      { select: [0, 0] },
      { fragment: cellsOf([]) },
    ],
  },
  {
    name: "pasted cells and columns cut open where they hold nothing leave a page that fits",
    doc: "one\n\n| A | B |\n| --- | --- |\n| c | d |\n\nend\n",
    steps: [
      { select: [0, 1] },
      { fragment: { content: [{ type: "tableCell" }], openStart: 1, openEnd: 0 } },
      { key: "Mod-z" },
      { fragment: { content: [{ type: "column" }], openStart: 1, openEnd: 1 } },
      { key: "Mod-z" },
      {
        fragment: {
          content: [{ type: "paragraph", content: [{ type: "tableHeader" }] }],
          openStart: 2,
          openEnd: 0,
        },
      },
      { key: "Mod-z" },
      { select: [3, 1] },
      { fragment: { content: [{ type: "tableCell" }], openStart: 1, openEnd: 0 } },
      { type: "x" },
    ],
  },
  {
    name: "blocks moved to where their item cannot have them stay, and stay selected",
    doc: "- [ ] a\n- [ ] b\n\n  > q\n\n  - c\n\nend\n",
    steps: [
      { select: [1, 0], to: [2, 0], blocks: true },
      { command: "moveBlock", args: { direction: "down" } },
      { select: [2, 0], blocks: true },
      { command: "moveBlock", args: { direction: "up" } },
      { command: "moveBlock", args: { direction: "down" } },
      { type: "x" },
    ],
  },
  {
    name: "a callout asked for with a kind of nothing is a note",
    doc: "one\n",
    steps: [
      { select: [0, 1] },
      { command: "setCallout", args: { kind: null } },
      { type: "x" },
      { key: "Mod-z" },
    ],
  },
  {
    name: "Tab past the last cell of a table whose last row is short",
    doc: UNEVEN,
    steps: [{ select: [5, 0] }, { key: "Tab" }, { type: "g" }],
  },
  {
    name: "an input method over selected cells",
    doc: TABLE,
    steps: [{ select: [0, 0], to: [1, 0] }, { compose: ["k", "か", "課"] }, { type: "x" }],
  },
  {
    name: "embeds inserted from a cell go after the table, and after a selected embed",
    doc: `${TABLE}\n![[old.png]]\n`,
    steps: [
      { select: [2, 1] },
      { command: "insertEmbeds", args: { targets: ["1.jpg", "2.jpg"] } },
      { select: [-2, 0], to: [-2, 1] },
      { command: "insertEmbeds", args: { targets: ["3.jpg"] } },
    ],
  },
  {
    name: "cells selected and Return: their text stays, the caret at the end of the last of them",
    doc: TABLE,
    steps: [
      { select: [0, 0], to: [3, 1] },
      { key: "Enter" },
      { type: "!" },
      { select: [3, 2], to: [0, 0] },
      { key: "Enter" },
      { select: [0, 0], to: [1, 1] },
      { key: "Enter" },
      { type: "?" },
    ],
  },
  {
    name: "cells selected and Shift-Return: their text stays, the caret at the end of the last of them",
    doc: NINE,
    steps: [...onCells("Shift-Enter"), { type: "!" }],
  },
  {
    name: "cells selected and Tab: every one of them goes to the first cell, some to the one after",
    doc: NINE,
    steps: [...onCells("Tab"), ...onCells("Tab", [ON_CELLS[1]!]), { type: "!" }],
  },
  {
    name: "cells selected and Shift-Tab: the cell before",
    doc: NINE,
    steps: onCells("Shift-Tab"),
  },
  {
    name: "cells selected and an arrow, in each direction",
    doc: NINE,
    steps: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].flatMap((key) => onCells(key)),
  },
  {
    name: "cells selected and Shift with an arrow, in each direction",
    doc: NINE,
    // Every edge is among them: there the selection stays, and the key is taken all the same.
    steps: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].flatMap((key) =>
      onCells(`Shift-${key}`),
    ),
  },
  {
    name: "cells selected and Escape selects the table, Mod-a the page",
    doc: NINE,
    steps: [...onCells("Escape"), ...onCells("Mod-a")],
  },
  {
    name: "cells selected and Delete: some are emptied, with every one the table goes",
    doc: NINE,
    steps: [...onCells("Delete", [ON_CELLS[2]!]), ...onCells("Delete", [ON_CELLS[0]!])],
  },
  {
    name: "every cell selected and a letter typed: it takes the place of their text, and undo gives it back",
    doc: TABLE,
    steps: [{ select: [0, 0], to: [3, 1] }, { type: "x" }, { type: "y" }, { key: "Mod-z" }],
  },
  {
    name: "every cell selected and Backspace: the table goes, and undo gives it back",
    doc: TABLE,
    steps: [{ select: [0, 0], to: [3, 1] }, { key: "Backspace" }, { key: "Mod-z" }],
  },
  {
    name: "every cell selected and something pasted: lines stay lines, cells fill the table",
    doc: TABLE,
    steps: [
      { select: [0, 0], to: [3, 1] },
      { paste: "x\ny" },
      { select: [0, 0], to: [3, -1] },
      { paste: "one" },
      { select: [0, 0], to: [3, -1] },
      { html: "<table><tr><td>1</td><td>2</td></tr></table>", text: "1 2" },
    ],
  },
  {
    name: "every cell selected and an input method: what it commits takes the place of their text",
    doc: TABLE,
    steps: [{ select: [0, 0], to: [3, 1] }, { compose: ["k", "か", "課"] }, { type: "x" }],
  },
  {
    name: "arrows with cells selected, and the shortcuts that clear them",
    doc: "| A | B |\n| --- | --- |\n| c | d |\n| e | f |\n\nafter\n",
    steps: [
      { select: [5, 0] },
      { key: "Shift-ArrowLeft" },
      { key: "ArrowLeft" },
      { select: [2, 1] },
      { key: "Shift-ArrowRight" },
      { key: "ArrowRight" },
      { select: [5, 0] },
      { key: "Shift-ArrowUp" },
      { key: "Mod-Backspace" },
      { key: "ArrowUp" },
      { select: [0, 0], to: [1, 1] },
      { key: "Mod-Delete" },
    ],
  },
  {
    name: "a table made by command in a line, and none inside a cell",
    doc: "a\n",
    steps: [
      { command: "insertTable", args: { rows: 2, columns: 2 } },
      { type: "x" },
      { key: "Tab" },
      { type: "y" },
      { command: "insertTable" },
    ],
  },
  {
    name: "a cell that holds one paragraph takes no other block: nothing splits the table",
    doc: TABLE,
    steps: [
      { select: [2, 1] },
      { command: "horizontalRule" },
      { command: "insertEmbed", args: "Page" },
      { command: "turnInto", args: "heading1" },
      { command: "turnInto", args: "toggle" },
      { key: "Mod-d" },
      { select: [2, 0], to: [2, 1] },
      { type: "---" },
      { select: [3, 0], to: [3, 1] },
      { type: "![[Page]]" },
      { select: [0, 0], to: [0, 1] },
      { type: "# - > x" },
    ],
  },
  {
    name: "input methods in a cell, and in the line of a toggle after it",
    doc: `${TABLE}\n${TOGGLES}`,
    steps: [
      { select: [2, 1] },
      { compose: ["k", "か", "かん", "感"] },
      { key: "Tab" },
      { compose: ["ㅎ", "하", "한"] },
      { select: [5, -1] },
      { compose: ["n", "ni", "你"] },
    ],
  },
  {
    name: "autocorrections in a cell, before and after the caret",
    doc: "| teh cat | **teh** |\n| --- | --- |\n| c | d |\n\nafter\n",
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
      { select: [0, 0] },
      {
        replace: [
          [0, 4],
          [0, 7],
        ],
        text: "dog",
        caret: [0, 0],
      },
      { select: [1, 3] },
      {
        replace: [
          [1, 0],
          [1, 3],
        ],
        text: "the",
        caret: [1, 3],
      },
      { type: "n" },
    ],
  },
  {
    name: "changes from elsewhere in the table a composition is in, and with cells selected",
    doc: TABLE,
    steps: [
      { select: [3, 1] },
      { composing: ["か"] },
      { remote: insertText("A", 1, "1") },
      { composing: ["かん"] },
      { remote: insertText("d", 0, "~") },
      { compose: ["感"] },
      { select: [0, 0], to: [2, 1] },
      { remote: insertText("c", 1, "2") },
      { remote: insertText("after", 0, "3") },
      { key: "Backspace" },
    ],
  },
  {
    name: "blocks selected by keys around a table, and the arrows past a toggle",
    doc: `one\n\n${TABLE}\n${TOGGLES}`,
    steps: [
      { key: "Escape" },
      { key: "Shift-ArrowDown" },
      { key: "Shift-ArrowDown" },
      { key: "Shift-ArrowUp" },
      { key: "ArrowDown" },
      { select: [8, 0] },
      { key: "ArrowLeft" },
      { key: "ArrowRight" },
    ],
  },
  {
    name: "ArrowDown from the last row of a table that ends a callout makes a line below it",
    doc: "> [!note] T\n> | A |\n> | --- |\n> | c |\n\nafter\n",
    steps: [{ select: [1, 1] }, { key: "ArrowDown" }, { type: "x" }],
  },
];

export const SCRIPTS: AuthoredScript[] = [
  ...[...HOSTED, ...EMBEDS].map((script): AuthoredScript => ({ ...script, schema: "hosted" })),
  ...HOSTED_GRID.map((script): AuthoredScript => ({
    ...script,
    schema: "hosted",
    tables: "grid",
  })),
  ...BASE.map((script): AuthoredScript => ({ ...script, schema: "lydie" })),
  ...[...LYDIE, ...EMBEDS, ...VIEW_ONLY, ...FOLDS, ...MORE, ...ELSEWHERE, ...LYDIE_INPUT].map(
    (script): AuthoredScript => ({
      ...script,
      schema: "lydie",
    }),
  ),
  ...[...TABLES, ...GRID, ...GRID_KEYS, ...LYDIE_CELL_INPUT].map((script): AuthoredScript => ({
    ...script,
    schema: "lydie",
    tables: "grid",
  })),
];
