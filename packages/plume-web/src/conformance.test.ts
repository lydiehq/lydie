import { afterEach, expect, setSystemTime, test } from "bun:test";

import { parse, schema as lydieSchema } from "@lydie/markdown";
import { lydiePreset, standardPreset, standardSchema } from "@lydie/plume";
import type { Preset } from "@lydie/plume";
import { Schema } from "prosemirror-model";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { macKeyEvent, sessionDriver, webDriver } from "../test/drive";
import type { Outcome, Step } from "../test/drive";
import { createEditor } from "./editor";
import { plumePlugins } from "./plugins";
import { plainViews } from "./views";

// Each script runs through a Plume Session and through prosemirror-view with the same preset;
// after every step both hold the same document, selection and toolbar state.
// `differs` says why the two may not agree yet; such a script must still differ.
type Script = { name: string; doc: string; steps: Step[]; differs?: string };

const SCRIPTS: Script[] = [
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
    name: "an input rule waits for a composition to end",
    doc: "\n",
    steps: [{ compose: "# " }, { type: "x" }],
  },
];

const TABLE = "| A | B |\n| --- | --- |\n| c | d |\n\nafter\n";

// With tables drawn as grids. Blocks: A 0, B 1, c 2, d 3, after 4.
const TABLE_SCRIPTS: Script[] = [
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

// The web editor's schema, whose cells hold any blocks (TipTap's), beside Markdown's one
// paragraph.
const blockCells = new Schema({
  nodes: lydieSchema.spec.nodes
    .update("tableCell", { ...lydieSchema.spec.nodes.get("tableCell"), content: "block+" })
    .update("tableHeader", { ...lydieSchema.spec.nodes.get("tableHeader"), content: "block+" }),
  marks: lydieSchema.spec.marks,
});

const TABLE_PRESETS: { name: string; schema: Schema; preset: Preset }[] = [
  {
    name: "grid, a paragraph a cell",
    schema: lydieSchema,
    preset: lydiePreset(lydieSchema, { mac: true, tables: "grid" }),
  },
  {
    name: "grid, blocks in a cell",
    schema: blockCells,
    preset: lydiePreset(blockCells, { mac: true, tables: "grid" }),
  },
];

const PRESETS: { name: string; schema: Schema; preset: Preset }[] = [
  {
    name: "standard",
    schema: standardSchema,
    preset: standardPreset(standardSchema, { mac: true }),
  },
  { name: "lydie", schema: lydieSchema, preset: lydiePreset(lydieSchema, { mac: true }) },
];

afterEach(() => {
  setSystemTime();
  document.body.replaceChildren();
});

const RUNS = [
  ...PRESETS.map((preset) => ({ ...preset, scripts: SCRIPTS })),
  ...TABLE_PRESETS.map((preset) => ({ ...preset, scripts: TABLE_SCRIPTS })),
];

for (const { name: presetName, schema, preset, scripts } of RUNS) {
  for (const script of scripts) {
    const run = script.differs ? test.failing : test;
    run(`${presetName}: ${script.name}`, async () => {
      const doc = schema.nodeFromJSON(parse(script.doc).doc.toJSON());
      const session = sessionDriver(schema, doc, preset);
      const web = webDriver(schema, doc, preset);
      const start = Date.UTC(2026, 0, 1);
      for (const [index, step] of script.steps.entries()) {
        // A second apart, so each step is its own undo step on both sides.
        setSystemTime(start + index * 1000);
        await session.run(step);
        await web.run(step);
        const expected: Outcome = session.outcome();
        expect({ step: index, ...web.outcome() }).toEqual({ step: index, ...expected });
      }
      web.destroy();
      session.destroy();
    });
  }
}

test("what the preset's commands ask of the host reaches onRequest", () => {
  const element = document.createElement("div");
  document.body.append(element);
  const requests: unknown[] = [];
  const doc = lydieSchema.nodeFromJSON(parse("a [link](https://a.co)\n").doc.toJSON());
  const editor = createEditor(element, {
    schema: lydieSchema,
    doc,
    preset: lydiePreset(lydieSchema, { mac: true }),
    mac: true,
    onRequest: (request) => requests.push(request),
  });
  editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(doc, 4)));
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { ...macKeyEvent("Mod-k"), bubbles: true, cancelable: true }),
  );
  expect(requests).toEqual([{ type: "host", name: "editLink", payload: { href: "https://a.co" } }]);
  editor.destroy();
});

test("a plugin asked before the preset sees plain text pasted as a real slice; `paste: false` leaves it", () => {
  for (const paste of [true, false]) {
    const seen: string[] = [];
    const before = new Plugin({
      props: {
        handlePaste: (_view, _event, slice) => {
          seen.push(slice.content.textBetween(0, slice.content.size, "|"));
          return false;
        },
      },
    });
    const doc = lydieSchema.nodeFromJSON(parse("x\n").doc.toJSON());
    const preset = lydiePreset(lydieSchema, { mac: true });
    const state = EditorState.create({
      doc,
      plugins: [before, ...plumePlugins(preset, { mac: true, paste })],
    });
    const element = document.createElement("div");
    document.body.append(element);
    const view = new EditorView(element, {
      state,
      nodeViews: plainViews(lydieSchema, preset).nodeViews,
    });
    view.pasteText("one\n\ntwo");
    expect(seen).toEqual(["one|two"]);
    expect(view.state.doc.textBetween(0, view.state.doc.content.size, "|")).toBe("one|twox");
    view.destroy();
  }
});
