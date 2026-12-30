import { describe, expect, test } from "bun:test";

import { schema } from "@lydie/markdown";
// The web editor's behaviour (@lydie/editor's extension tests) on Lydie's Markdown schema, where a
// fold is "+" or "-" rather than "open" or "closed".
import { Session } from "@lydie/plume";
import { ReferenceView } from "@lydie/plume/testing";
import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { Selection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import type { Mappable } from "prosemirror-transform";

import { expectInStep, open, preset } from "../test/open";
import { lydiePreset } from "./index";

type Json = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Json[];
  text?: string;
  marks?: Json[];
};

const text = (value: string): Json => ({ type: "text", text: value });
const p = (value?: string): Json =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const h = (level: number, value: string): Json => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const li = (...content: Json[]): Json => ({ type: "listItem", content });
const ul = (...items: Json[]): Json => ({ type: "bulletList", content: items });
const ol = (start: number, ...items: Json[]): Json => ({
  type: "orderedList",
  attrs: { start },
  content: items,
});
const task = (checked: boolean, value: string): Json => ({
  type: "taskItem",
  attrs: { checked },
  content: [p(value)],
});
const toggle = (fold: "+" | "-", ...content: Json[]): Json => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold },
  content,
});
const callout = (kind: string, ...content: Json[]): Json => ({
  type: "callout",
  attrs: { kind, title: null, fold: null },
  content,
});

function editor(markdown: string) {
  const opened = open(markdown);
  const { session, view } = opened;
  // Without the empty paragraph the preset keeps at the end, as the web's tests leave it out.
  const blocks = () => {
    const content = (session.state.doc.toJSON() as Json).content!;
    const last = content[content.length - 1]!;
    const trailing = content.length > 1 && last.type === "paragraph" && !last.content;
    return trailing ? content.slice(0, -1) : content;
  };
  // The caret `offset` into the first block whose text is `value`.
  const caretIn = (value: string, offset = 0) => {
    const index = view.blocks.findIndex((block) => block.text === value);
    if (index < 0) throw new Error(`no block "${value}"`);
    opened.caret(index, offset);
  };
  const typeEach = (value: string) => {
    for (const char of value) view.type(char);
  };
  const press = (key: string) => view.send({ type: "key", key }).handled;
  const backspace = () => view.send({ type: "delete", direction: "backward", unit: "character" });
  const caret = () => {
    const head = view.selection!.head;
    return { text: view.block(head.block).text, offset: head.offset };
  };
  return { ...opened, blocks, caretIn, typeEach, press, backspace, caret };
}

describe("typing", () => {
  test.each([
    ["# ", { type: "heading", attrs: { level: 1 } }],
    ["- ", { type: "bulletList" }],
    ["1. ", { type: "orderedList" }],
    ["[ ] ", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false } }] }],
    ["[x] ", { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true } }] }],
    ["> ", { type: "blockquote" }],
    ['" ', { type: "blockquote" }],
    ["“ ", { type: "blockquote" }],
    ["``` ", { type: "codeBlock", attrs: { language: null } }],
    ["```ts ", { type: "codeBlock", attrs: { language: "ts" } }],
    ["~~~ ", { type: "codeBlock" }],
    ["$$ ", { type: "mathBlock" }],
    ["[!warning] ", { type: "callout", attrs: { kind: "warning", fold: null } }],
    ["> [!tip]- ", { type: "callout", attrs: { kind: "tip", title: null, fold: "-" } }],
    [":::aside ", { type: "directive", attrs: { name: "aside" } }],
    ["[^1]: ", { type: "footnoteDefinition", attrs: { label: "1" } }],
    ["---", { type: "horizontalRule" }],
    // `---` after a keyboard's smart dashes.
    ["—-", { type: "horizontalRule" }],
  ])("%s makes the block", (input, expected) => {
    const { session, view, blocks, typeEach } = editor("\n");
    typeEach(input);
    expect(blocks()[0]).toMatchObject(expected);
    expectInStep(session, view);
  });

  test("makes marks from Markdown syntax, Notion's single tildes included", () => {
    const { session, view, blocks, typeEach } = editor("\n");
    typeEach("**b** *i* ~~s~~ `c` ==h== ~t~ __u__ _v_ ");
    const marked = (blocks()[0]!.content ?? [])
      .filter((node) => node.marks)
      .map((node) => [node.text, node.marks![0]!.type]);
    expect(marked).toEqual([
      ["b", "bold"],
      ["i", "italic"],
      ["s", "strike"],
      ["c", "code"],
      ["h", "highlight"],
      ["t", "strike"],
      ["u", "bold"],
      ["v", "italic"],
    ]);
    expectInStep(session, view);
  });

  test("leaves tildes alone where they are not strike", () => {
    const { blocks, typeEach } = editor("\n");
    typeEach("about ~5 and ~ 6 a~b~ ");
    expect(blocks()).toEqual([p("about ~5 and ~ 6 a~b~ ")]);
  });

  test("makes inline nodes from wiki links, footnotes and math", () => {
    const { session, view, blocks, typeEach } = editor("\n");
    typeEach("see [[Note#Heading|alias]] and [^2] and $x^2$ but not $5 and $");
    const inline = blocks()[0]!.content!;
    expect(inline.find((node) => node.type === "wikiLink")?.attrs).toEqual({
      target: "Note",
      heading: "Heading",
      blockId: null,
      alias: "alias",
    });
    expect(inline.find((node) => node.type === "footnoteReference")?.attrs).toEqual({ label: "2" });
    expect(inline.filter((node) => node.type === "mathInline")).toEqual([
      { type: "mathInline", content: [text("x^2")] },
    ]);
    const plain = inline.filter((node) => node.type === "text").map((node) => node.text);
    expect(plain.join("|")).toBe("see | and | and | but not $5 and $");
    expectInStep(session, view);
  });

  test("a block that is only `![[target]]` becomes an embed", () => {
    const { session, view, blocks, typeEach } = editor("\n");
    typeEach("![[Note#^b1|Alias]]");
    expect(blocks()[0]).toEqual({
      type: "embed",
      attrs: { target: "Note", heading: null, blockId: "b1", alias: "Alias" },
    });
    expectInStep(session, view);
  });
});

describe("toggles", () => {
  // Notion's flow: Enter on a toggle's line, Backspace the new toggle into text, Tab it into the
  // toggle above and go on typing there.
  test("Enter, Backspace, Tab puts the new line inside a closed toggle, which opens", () => {
    const { session, view, blocks, caretIn, press, backspace, typeEach } =
      editor("> [!toggle]-\n> Title\n");
    caretIn("Title", 5);
    view.send({ type: "split" });
    expect(blocks()).toEqual([toggle("-", p("Title")), toggle("-", p())]);
    backspace();
    expect(blocks()).toEqual([toggle("-", p("Title")), p()]);
    expect(press("Tab")).toBe(true);
    typeEach("body");
    expect(blocks()).toEqual([toggle("+", p("Title"), p("body"))]);
    expectInStep(session, view);
  });

  test.each([
    [
      "closed toggle",
      "> [!toggle]-\n> line\n>\n> hidden\n",
      [toggle("-", p()), toggle("-", p("line"), p("hidden"))],
    ],
    [
      "toggle heading",
      "> [!toggle]-\n> ## line\n>\n> hidden\n",
      [p(), toggle("-", h(2, "line"), p("hidden"))],
    ],
  ])("Enter at the start of a %s's line moves it down a line", (_name, markdown, expected) => {
    const { session, view, blocks, caretIn, caret } = editor(markdown);
    caretIn("line");
    view.send({ type: "split" });
    expect(blocks()).toEqual(expected);
    expect(caret()).toEqual({ text: "line", offset: 0 });
    expectInStep(session, view);
  });

  test("Enter in the middle of a closed toggle heading carries the rest into a paragraph", () => {
    const { blocks, caretIn, view } = editor("> [!toggle]-\n> ## onetwo\n");
    caretIn("onetwo", 3);
    view.send({ type: "split" });
    expect(blocks()).toEqual([toggle("-", h(2, "one")), p("two")]);
  });

  test("Enter in an empty toggle turns it into text", () => {
    const { session, view, blocks, caretIn, backspace } = editor("> [!toggle]-\n> x\n");
    caretIn("x", 1);
    backspace();
    view.send({ type: "split" });
    expect(blocks()).toEqual([p()]);
    expectInStep(session, view);
  });

  test("Backspace at the start of the line unwraps the toggle", () => {
    const { blocks, caretIn, backspace } = editor("> [!toggle]+\n> # title\n>\n> body\n");
    caretIn("title");
    backspace();
    expect(blocks()).toEqual([h(1, "title"), p("body")]);
  });

  test("Shift-Tab moves a block out to just after the toggle", () => {
    const { session, view, blocks, caretIn, press, caret } = editor(
      "> [!toggle]+\n> line\n>\n> a\n>\n> b\n>\n> c\n\nx\n",
    );
    caretIn("b", 1);
    expect(press("Shift-Tab")).toBe(true);
    expect(blocks()).toEqual([toggle("+", p("line"), p("a"), p("c")), p("b"), p("x")]);
    expect(caret()).toEqual({ text: "b", offset: 1 });
    expectInStep(session, view);
  });

  test("Tab moves a list's first item into a list of its kind, joining one the toggle ends with", () => {
    const { blocks, caretIn, press } = editor("> [!toggle]+\n> line\n\n- a\n- b\n");
    caretIn("a");
    press("Tab");
    expect(blocks()).toEqual([toggle("+", p("line"), ul(li(p("a")))), ul(li(p("b")))]);
    caretIn("b");
    press("Tab");
    expect(blocks()).toEqual([toggle("+", p("line"), ul(li(p("a")), li(p("b"))))]);
  });
});

describe("a callout's edge", () => {
  test("Backspace on an empty line between two toggles removes it and keeps them apart", () => {
    const { session, view, blocks, caretIn, backspace, caret } = editor(
      "> [!toggle]+\n> A\n>\n> a1\n\nz\n\n> [!toggle]+\n> B\n>\n> b1\n",
    );
    caretIn("z", 1);
    backspace();
    backspace();
    expect(blocks()).toEqual([toggle("+", p("A"), p("a1")), toggle("+", p("B"), p("b1"))]);
    expect(caret()).toEqual({ text: "a1", offset: 2 });
    expectInStep(session, view);
  });

  test.each([
    [
      "Backspace joins text to a closed toggle's line, not to its hidden blocks",
      "> [!toggle]-\n> A\n>\n> a1\n\nx\n\ny\n",
      ["x", 0, "backward"],
      [toggle("-", p("Ax"), p("a1")), p("y")],
      { text: "Ax", offset: 1 },
    ],
    [
      "Backspace lifts the first line out of a callout below a callout",
      "> [!note]\n> n\n\n> [!warning]\n> w\n>\n> w2\n",
      ["w", 0, "backward"],
      [callout("note", p("n")), p("w"), callout("warning", p("w2"))],
      { text: "w", offset: 0 },
    ],
    [
      "Delete at the end of a toggle unwraps the toggle below instead of joining them",
      "> [!toggle]+\n> A\n>\n> a1\n\n> [!toggle]+\n> B\n>\n> b1\n",
      ["a1", 2, "forward"],
      [toggle("+", p("A"), p("a1")), p("B"), p("b1")],
      { text: "a1", offset: 2 },
    ],
    [
      "Delete at the end of a closed toggle's line pulls up the next line, not a hidden one",
      "> [!toggle]-\n> A\n>\n> a1\n\nx\n\ny\n",
      ["A", 1, "forward"],
      [toggle("-", p("Ax"), p("a1")), p("y")],
      { text: "Ax", offset: 1 },
    ],
    [
      "Delete before a toggle unwraps it",
      "x\n\n> [!toggle]+\n> B\n>\n> b1\n",
      ["x", 1, "forward"],
      [p("x"), p("B"), p("b1")],
      { text: "x", offset: 1 },
    ],
  ] as const)("%s", (_name, markdown, [at, offset, direction], expected, after) => {
    const { session, view, blocks, caretIn, caret } = editor(markdown);
    caretIn(at, offset);
    view.send({ type: "delete", direction, unit: "character" });
    expect(blocks()).toEqual([...expected]);
    expect(caret()).toEqual(after);
    expectInStep(session, view);
  });
});

describe("turn into", () => {
  const turn = (markdown: string, at: string, type: string) => {
    const opened = editor(markdown);
    opened.caretIn(at);
    expect(opened.view.send({ type: "command", name: "turnInto", args: { type } }).handled).toBe(
      true,
    );
    expectInStep(opened.session, opened.view);
    return opened.blocks();
  };

  test.each([
    [
      "takes a list item out of its list",
      "- a\n- b\n- c\n",
      "b",
      "heading1",
      [ul(li(p("a"))), h(1, "b"), ul(li(p("c")))],
    ],
    [
      "keeps an ordered list's numbering after the item that left",
      "1. a\n2. b\n3. c\n",
      "b",
      "paragraph",
      [ol(1, li(p("a"))), p("b"), ol(3, li(p("c")))],
    ],
    [
      "joins a list of its kind beside it",
      "- a\n\nb\n",
      "b",
      "bulletList",
      [ul(li(p("a")), li(p("b")))],
    ],
    [
      "makes a closed toggle heading when nothing is under the line",
      "line\n",
      "line",
      "toggleHeading2",
      [toggle("-", h(2, "line"))],
    ],
    [
      "brings a list item's nested blocks into a toggle, which is open",
      "- parent\n  - child\n",
      "parent",
      "toggle",
      [toggle("+", p("parent"), ul(li(p("child"))))],
    ],
    [
      "turns code into text line by line",
      "```\na\nb\n```\n",
      "a\nb",
      "paragraph",
      [{ type: "paragraph", content: [text("a"), { type: "hardBreak" }, text("b")] }],
    ],
  ] as const)("%s", (_name, markdown, at, type, expected) => {
    expect(turn(markdown, at, type)).toEqual(expected as unknown as Json[]);
  });
});

describe("Notion's keys", () => {
  test.each([
    ["Mod-Alt-4", "taskList"],
    ["Mod-Alt-5", "bulletList"],
    ["Mod-Alt-6", "orderedList"],
    ["Mod-Alt-8", "codeBlock"],
    ["Mod-Alt-1", "heading"],
  ])("%s makes a %s", (key, type) => {
    const { blocks, caretIn, press } = editor("line\n");
    caretIn("line");
    press(key);
    expect(blocks()[0]!.type).toBe(type);
  });

  test("Mod-Alt-0 lifts a nested list item all the way out", () => {
    const { session, view, blocks, caretIn, press } = editor("- a\n  - b\n");
    caretIn("b");
    press("Mod-Alt-0");
    expect(blocks()[1]).toEqual(p("b"));
    expectInStep(session, view);
  });

  test("Mod-Alt-7 turns the block into a toggle and back", () => {
    const { blocks, caretIn, press } = editor("toggle me\n");
    caretIn("toggle me");
    press("Mod-Alt-7");
    expect(blocks()).toEqual([toggle("-", p("toggle me"))]);
    press("Mod-Alt-7");
    expect(blocks()).toEqual([p("toggle me")]);
  });

  test("Mod-Enter ticks the task, folds a callout, and never breaks the line", () => {
    const tasks = editor("- [ ] todo\n");
    tasks.caretIn("todo");
    tasks.press("Mod-Enter");
    expect(tasks.blocks()).toEqual([{ type: "taskList", content: [task(true, "todo")] }]);

    const folds = editor("> [!tip]+\n> x\n");
    folds.caretIn("x");
    folds.press("Mod-Enter");
    expect(folds.blocks()[0]!.attrs!.fold).toBe("-");

    const plain = editor("plain\n");
    plain.caretIn("plain");
    expect(plain.press("Mod-Enter")).toBe(true);
    expect(plain.blocks()).toEqual([p("plain")]);
  });

  test("Mod-d duplicates the block below and moves into the copy", () => {
    const { session, view, blocks, caretIn, press, caret } = editor("one\n\ntwo\n");
    caretIn("one", 2);
    press("Mod-d");
    expect(blocks()).toEqual([p("one"), p("one"), p("two")]);
    expect(view.selection!.head).toEqual({ block: view.blocks[1]!.key, offset: 2 });
    expect(caret()).toEqual({ text: "one", offset: 2 });
    expectInStep(session, view);
  });

  test("Mod-Shift-ArrowUp and Down move the block and keep the caret in it", () => {
    const { session, view, blocks, caretIn, press, caret } = editor("one\n\ntwo\n\nthree\n");
    caretIn("two", 1);
    press("Mod-Shift-ArrowUp");
    expect(blocks()).toEqual([p("two"), p("one"), p("three")]);
    expect(press("Mod-Shift-ArrowUp")).toBe(true);
    press("Mod-Shift-ArrowDown");
    press("Mod-Shift-ArrowDown");
    expect(blocks()).toEqual([p("one"), p("three"), p("two")]);
    expect(caret()).toEqual({ text: "two", offset: 1 });
    expectInStep(session, view);
  });

  test("Mod-Alt-t closes every foldable callout when one is open, else opens them all", () => {
    const { blocks, caretIn, press } = editor(
      "> [!note]+\n> a\n\n> [!note]-\n> b\n\n> [!note]\n> c\n\nx\n",
    );
    caretIn("x");
    press("Mod-Alt-t");
    expect(blocks().map((block) => block.attrs?.fold)).toEqual(["-", "-", null, undefined]);
    press("Mod-Alt-t");
    expect(blocks().map((block) => block.attrs?.fold)).toEqual(["+", "+", null, undefined]);
  });

  test("Mod-a selects the block's text first, then the document", () => {
    const { session, view, caretIn, press } = editor("one\n\ntwo\n");
    caretIn("two", 1);
    press("Mod-a");
    const { from, to } = session.state.selection;
    expect(session.state.doc.textBetween(from, to)).toBe("two");
    press("Mod-a");
    expect(session.state.selection.from).toBe(0);
    expect(session.state.selection.to).toBe(session.state.doc.content.size);
    expectInStep(session, view);
  });
});

describe("Tab and Backspace", () => {
  test("Tab types a tab into text; Shift-Tab takes it back, then leaves the key", () => {
    const { blocks, caretIn, press } = editor("ab\n");
    caretIn("ab", 1);
    expect(press("Tab")).toBe(true);
    expect(blocks()).toEqual([p("a\tb")]);
    expect(press("Shift-Tab")).toBe(true);
    expect(blocks()).toEqual([p("ab")]);
    expect(press("Shift-Tab")).toBe(false);
  });

  test("Tab at the start of a list item nests it, Shift-Tab brings it back", () => {
    const { session, view, blocks, caretIn, press } = editor("- one\n- two\n");
    caretIn("two");
    press("Tab");
    expect(blocks()).toEqual([ul(li(p("one"), ul(li(p("two")))))]);
    press("Shift-Tab");
    expect(blocks()).toEqual([ul(li(p("one")), li(p("two")))]);
    expectInStep(session, view);
  });

  // TipTap's list keymap; ProseMirror alone would move the line into the item as a second block.
  test("Backspace at the start of a line after a list joins it to the list's last line", () => {
    const { session, view, blocks, caretIn, backspace, caret } = editor("- a\n- b\n\nc\n");
    caretIn("c");
    backspace();
    expect(blocks()).toEqual([ul(li(p("a")), li(p("bc")))]);
    expect(caret()).toEqual({ text: "bc", offset: 1 });
    expectInStep(session, view);
  });

  test("three Returns at the end of a code block leave it", () => {
    const { session, view, blocks, caretIn } = editor("```\nx\n```\n");
    caretIn("x", 1);
    for (let press = 0; press < 3; press++) view.send({ type: "split" });
    expect(blocks()).toEqual([
      { type: "codeBlock", attrs: { language: null }, content: [text("x")] },
      p(),
    ]);
    expect(view.selection!.head.block).toBe(view.blocks[1]!.key);
    expectInStep(session, view);
  });
});

test("a URL typed before a space becomes a link, but not with a full stop after it", () => {
  const { blocks, typeEach } = editor("\n");
  typeEach("see https://lydie.co https://lydie.co. ");
  expect(blocks()[0]!.content).toEqual([
    text("see "),
    {
      ...text("https://lydie.co"),
      marks: [{ type: "link", attrs: { href: "https://lydie.co", title: null } }],
    },
    text(" https://lydie.co. "),
  ]);
});

const quote = (...content: Json[]): Json => ({ type: "blockquote", content });
const tasks = (...items: Json[]): Json => ({ type: "taskList", content: items });
const column = (...content: Json[]): Json => ({ type: "column", attrs: { width: null }, content });
const row = (...columns: Json[]): Json => ({ type: "columnList", content: columns });

// Expected values are what @lydie/editor (TipTap) does with the same keys: its tests where it
// has them, else the editor run on the same document.
describe("Delete and Backspace as the web has them", () => {
  test.each([
    [
      "Delete at the end of an item joins the next item's line",
      "- a\n- b\n\nx\n",
      ["a", 1],
      "forward",
      [ul(li(p("ab"))), p("x")],
      { text: "ab", offset: 1 },
    ],
    [
      "Delete at the end of a nested list's last item joins the outer list's next line",
      "- a\n  - b\n- c\n\nx\n",
      ["b", 1],
      "forward",
      [ul(li(p("a"), ul(li(p("bc"))))), p("x")],
      { text: "bc", offset: 1 },
    ],
    [
      "Delete at the end of a to-do joins the next to-do",
      "- [ ] a\n- [ ] b\n\nx\n",
      ["a", 1],
      "forward",
      [tasks(task(false, "ab")), p("x")],
      { text: "ab", offset: 1 },
    ],
    [
      "Delete in an empty item removes the item",
      "- a\n- \n- c\n\nx\n",
      ["", 0],
      "forward",
      [ul(li(p("a")), li(p("c"))), p("x")],
      { text: "c", offset: 0 },
    ],
    [
      "Backspace at the start of a quote's later block takes it out",
      "> a\n>\n> b\n\nx\n",
      ["b", 0],
      "backward",
      [quote(p("a")), p("b"), p("x")],
      { text: "b", offset: 0 },
    ],
    [
      "Backspace at the start of a line after a quote joins the quote's last line",
      "> a\n\nb\n",
      ["b", 0],
      "backward",
      [quote(p("ab"))],
      { text: "ab", offset: 1 },
    ],
    [
      "Backspace at the start of the first block, a code block, makes it text",
      "```\nx\n```\n\nb\n",
      ["x", 0],
      "backward",
      [p("x"), p("b")],
      { text: "x", offset: 0 },
    ],
  ] as const)("%s", (_name, markdown, [at, offset], direction, expected, after) => {
    const { session, view, blocks, caretIn, caret } = editor(markdown);
    caretIn(at, offset);
    view.send({ type: "delete", direction, unit: "character" });
    expect(blocks()).toEqual([...expected] as Json[]);
    expect(caret()).toEqual(after);
    expectInStep(session, view);
  });

  test("Delete in an empty line before a list removes the line", () => {
    const { session, view, blocks, caretIn, caret } = editor("a\n\n- b\n");
    caretIn("a", 1);
    view.send({ type: "split" });
    view.send({ type: "delete", direction: "forward", unit: "character" });
    expect(blocks()).toEqual([p("a"), ul(li(p("b")))]);
    expect(caret()).toEqual({ text: "b", offset: 0 });
    expectInStep(session, view);
  });

  test("Backspace in an empty heading at the start of the document makes it a paragraph", () => {
    const { session, view, blocks, caretIn, backspace } = editor("# x\n\nb\n");
    caretIn("x", 1);
    backspace();
    backspace();
    expect(blocks()).toEqual([p(), p("b")]);
    expectInStep(session, view);
  });
});

describe("commands", () => {
  test("callout and directive wrap the block; callout again unwraps it", () => {
    const { session, view, blocks, caretIn } = editor("hi\n");
    caretIn("hi");
    view.send({ type: "command", name: "callout", args: { kind: "danger" } });
    expect(blocks()).toEqual([
      { type: "callout", attrs: { kind: "danger", title: null, fold: null }, content: [p("hi")] },
    ]);
    view.send({ type: "command", name: "callout" });
    expect(blocks()).toEqual([p("hi")]);
    view.send({ type: "command", name: "directive", args: { name: "aside" } });
    expect(blocks()).toEqual([
      { type: "directive", attrs: { name: "aside", attrs: {} }, content: [p("hi")] },
    ]);
    expectInStep(session, view);
  });

  test("inserts wiki links, footnote references, inline math and embeds", () => {
    const { session, view, blocks, caretIn } = editor("\n");
    caretIn("");
    for (const [name, args] of [
      ["insertWikiLink", { target: "Note" }],
      ["insertFootnoteReference", { label: "a" }],
      ["insertMathInline", { latex: "y" }],
    ] as const) {
      expect(view.send({ type: "command", name, args }).handled).toBe(true);
    }
    expect(blocks()[0]!.content!.map((node) => node.type)).toEqual([
      "wikiLink",
      "footnoteReference",
      "mathInline",
    ]);
    view.send({ type: "command", name: "insertEmbed", args: { target: "Other" } });
    expect(blocks().some((block) => block.type === "embed")).toBe(true);
    expectInStep(session, view);
  });

  test("insertColumns replaces an empty line, else goes after the block, two to five", () => {
    const { session, view, blocks, caretIn, caret } = editor("Intro\n");
    caretIn("Intro", 5);
    view.send({ type: "split" });
    view.send({ type: "command", name: "insertColumns", args: { count: 3 } });
    expect(blocks()).toEqual([p("Intro"), row(column(p()), column(p()), column(p()))]);
    expect(session.state.selection.$from.node(-1).type.name).toBe("column");
    expect(session.state.selection.$from.index(1)).toBe(0);
    caretIn("Intro", 3);
    view.send({ type: "command", name: "insertColumns", args: { count: 9 } });
    expect(blocks().map((block) => block.content?.length)).toEqual([1, 5, 3]);
    expect(caret()).toEqual({ text: "", offset: 0 });
    expectInStep(session, view);
  });
});

describe("what the preset adds besides keys", () => {
  test("a document that ends in anything but a paragraph gets an empty one to type in", () => {
    const { session, caretIn } = editor("- a\n");
    caretIn("a", 1);
    expect((session.state.doc.toJSON() as Json).content).toEqual([ul(li(p("a"))), p()]);
  });

  test("closing the toggle the caret is in puts the caret at the end of its line", () => {
    const { session, view, caretIn, press, caret } = editor("> [!toggle]+\n> line\n>\n> body\n");
    caretIn("body", 2);
    press("Mod-Enter");
    expect(view.blocks.map((block) => block.type)).toEqual(["paragraph", "fold", "paragraph"]);
    expect(caret()).toEqual({ text: "line", offset: 4 });
    expectInStep(session, view);
  });

  test("a callout closed as the web writes it folds too, and unfolds the same way", () => {
    const doc = {
      type: "doc",
      content: [
        {
          ...toggle("-", p("line"), p("body")),
          attrs: { kind: "toggle", title: null, fold: "closed" },
        },
      ],
    };
    const session = new Session({ ...preset, schema, doc, mac: true });
    const fold = session.blocks[1]!;
    expect(fold.type).toBe("fold");
    session.dispatch({ type: "event", key: fold.key, name: "unfold" });
    expect(session.state.doc.firstChild!.attrs.fold).toBe("open");
    expect(session.blocks.map((block) => block.text)).toEqual(["line", "body", ""]);
  });

  test.each([
    ["an open slice", { content: [h(1, "Big")], openStart: 1, openEnd: 1 }],
    ["a whole heading", { content: [h(1, "Big")] }],
  ])("a heading pasted into a toggle's line goes in as its text (%s)", (_name, fragment) => {
    const { session, view, blocks, caretIn } = editor("> [!toggle]-\n> abc\n");
    caretIn("abc", 3);
    view.send({ type: "paste", fragment });
    expect(blocks()).toEqual([toggle("-", p("abcBig"))]);
    expectInStep(session, view);
  });

  test("a heading pasted into an empty paragraph still makes it a heading", () => {
    const { blocks, caretIn, view } = editor("\n");
    caretIn("");
    view.send({ type: "paste", fragment: { content: [h(1, "Big")], openStart: 1, openEnd: 1 } });
    expect(blocks()).toEqual([h(1, "Big")]);
  });

  test("a URL pasted over a selection links it", () => {
    const { session, view, blocks, at } = editor("word\n");
    view.send({ type: "select", anchor: at(0, 0), head: at(0, 4) });
    view.send({ type: "paste", text: "https://example.com" });
    expect(blocks()).toEqual([
      {
        type: "paragraph",
        content: [
          {
            ...text("word"),
            marks: [{ type: "link", attrs: { href: "https://example.com", title: null } }],
          },
        ],
      },
    ]);
    expectInStep(session, view);
  });

  test("Ctrl-Shift digits change the block off Apple keyboards only", () => {
    for (const mac of [false, true]) {
      const opened = open("line\n", lydiePreset(schema, { mac }));
      opened.caret(0, 0);
      expect(opened.view.send({ type: "key", key: "Ctrl-Shift-1" }).handled).toBe(!mac);
      expect(opened.session.state.doc.firstChild!.type.name).toBe(mac ? "paragraph" : "heading");
    }
  });

  test("Mod-Enter beside a wiki link asks the host to open it", () => {
    const { view, typeEach } = editor("\n");
    typeEach("see [[Note]]");
    expect(view.send({ type: "key", key: "Mod-Enter" }).requests).toEqual([
      {
        type: "openLink",
        node: "wikiLink",
        attrs: { target: "Note", heading: null, blockId: null, alias: null },
      },
    ]);
  });

  test("Mod-k asks for the link editor on a selection or a link, and is left alone otherwise", () => {
    const { session, view, at, caretIn } = editor("go [here](https://a.co) now\n");
    caretIn("go here now", 1);
    expect(view.send({ type: "key", key: "Mod-k" }).handled).toBe(false);
    caretIn("go here now", 5);
    expect(view.send({ type: "key", key: "Mod-k" }).requests).toEqual([
      { type: "host", name: "editLink", payload: { href: "https://a.co" } },
    ]);
    const { from, to } = session.state.selection;
    expect(session.state.doc.textBetween(from, to)).toBe("here");
    view.send({ type: "select", anchor: at(0, 8), head: at(0, 11) });
    expect(view.send({ type: "key", key: "Mod-k" }).requests).toEqual([
      { type: "host", name: "editLink", payload: { href: null } },
    ]);
    expect(view.requests).toHaveLength(2);
  });

  test("a command given a block acts on that block and leaves the caret where it was", () => {
    const { session, view, blocks, caretIn, caret } = editor("one\n\ntwo\n");
    caretIn("one", 2);
    const two = view.blocks[1]!.key;
    const update = view.send({
      type: "command",
      name: "turnInto",
      args: { type: "heading1" },
      block: two,
    });
    expect(update.handled).toBe(true);
    expect(blocks()).toEqual([p("one"), h(1, "two")]);
    expect(caret()).toEqual({ text: "one", offset: 2 });
    expectInStep(session, view);
  });
});

// What TipTap did where the preset first differed (@lydie/editor's plume.test.ts).
describe("as TipTap did it", () => {
  test("Mod-b on a partly bold selection makes all of it bold, and the toolbar says so", () => {
    const { view, blocks, at } = editor("**ab**cd\n");
    view.send({ type: "select", anchor: at(0, 0), head: at(0, 4) });
    expect(view.last!.format.marks).toEqual([]);
    expect(view.send({ type: "key", key: "Mod-b" }).format.marks).toEqual(["bold"]);
    expect(blocks()).toEqual([
      { type: "paragraph", content: [{ ...text("abcd"), marks: [{ type: "bold" }] }] },
    ]);
  });

  test("Shift-Return in a code block leaves it", () => {
    const { session, view, caretIn } = editor("```\nx\n```\n");
    caretIn("x", 1);
    view.send({ type: "lineBreak" });
    expect(session.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(session.state.doc.firstChild!.textContent).toBe("x");
  });

  test("Return keeps the marks the line ends with for the next line", () => {
    const { view, blocks, caretIn } = editor("**ab**\n");
    caretIn("ab", 2);
    view.send({ type: "split" });
    view.type("x");
    expect(blocks()[1]).toEqual({
      type: "paragraph",
      content: [{ ...text("x"), marks: [{ type: "bold" }] }],
    });
  });

  test("taking a rule back also removes the paragraph appended after it", () => {
    const { session, view, typeEach, backspace } = editor("\n");
    typeEach("- ");
    backspace();
    expect((session.state.doc.toJSON() as Json).content).toEqual([p("- ")]);
    expectInStep(session, view);
  });

  test("undo right after a rule takes back only the rule", () => {
    const { session, view, typeEach, press } = editor("\n");
    typeEach("# ");
    press("Mod-z");
    expect((session.state.doc.toJSON() as Json).content).toEqual([p("# ")]);
    expectInStep(session, view);
  });
});

// What the web editor needs to run on the preset without working around it.
describe("for the web editor", () => {
  test("folds the preset makes are written in the schema's form", () => {
    const own = lydiePreset(schema, { mac: true, fold: "editor" });
    const typed = open("\n", own);
    typed.caret(0, 0);
    for (const char of "[!tip]- ") typed.view.type(char);
    expect(typed.session.state.doc.firstChild!.attrs).toMatchObject({
      kind: "tip",
      fold: "closed",
    });
    const keyed = open("line\n", own);
    keyed.caret(0, 1);
    keyed.view.send({ type: "key", key: "Mod-Alt-7" });
    expect(keyed.session.state.doc.firstChild!.attrs).toMatchObject({
      kind: "toggle",
      fold: "closed",
    });
  });

  test("Markdown typed in inline code stays text", () => {
    const { blocks, caretIn, typeEach } = editor("`a`\n");
    caretIn("a", 1);
    typeEach(" **b**");
    expect(blocks()).toEqual([
      { type: "paragraph", content: [{ ...text("a **b**"), marks: [{ type: "code" }] }] },
    ]);
  });

  test("Return runs the rules that take in a newline, and only those", () => {
    const code = editor("\n");
    code.caretIn("");
    code.typeEach("```ts");
    code.view.send({ type: "split" });
    expect(code.blocks()).toEqual([{ type: "codeBlock", attrs: { language: "ts" } }]);
    const link = editor("\n");
    link.caretIn("");
    link.typeEach("see https://a.co");
    link.view.send({ type: "split" });
    expect(link.session.state.doc.childCount).toBe(2);
    expect(link.session.state.doc.textContent).toBe("see https://a.co");
  });

  test("an image typed as Markdown becomes an image", () => {
    const { blocks, caretIn, typeEach } = editor("\n");
    caretIn("");
    typeEach("see ![cat](c.png)");
    expect(blocks()[0]!.content).toEqual([
      text("see "),
      { type: "image", attrs: { src: "c.png", alt: "cat", title: null } },
    ]);
  });

  test("insert commands take the web editor's argument shapes", () => {
    const { view, blocks, caretIn } = editor("\n");
    caretIn("");
    view.send({ type: "command", name: "insertFootnoteReference", args: "a" });
    view.send({ type: "command", name: "insertMathInline", args: "y" });
    view.send({ type: "command", name: "insertWikiLink", args: "Note#Part" });
    expect(blocks()[0]!.content).toEqual([
      { type: "footnoteReference", attrs: { label: "a" } },
      { type: "mathInline", content: [text("y")] },
      { type: "wikiLink", attrs: { target: "Note", heading: "Part", blockId: null, alias: null } },
    ]);
  });

  test("turnInto takes a range of blocks other than the selection's", () => {
    const { session, view, blocks, caretIn, caret } = editor("one\n\ntwo\n");
    caretIn("one", 2);
    const second = session.state.doc.child(1);
    const from = session.state.doc.child(0).nodeSize;
    const range = { from, to: from + second.nodeSize };
    view.send({ type: "command", name: "turnInto", args: { type: "bulletList", range } });
    expect(blocks()).toEqual([p("one"), ul(li(p("two")))]);
    expect(caret()).toEqual({ text: "two", offset: 3 });
  });

  test("block commands act on a host's selection of blocks and keep it", () => {
    // The web's block selection, as the host defines it: whole sibling blocks.
    class Blocks extends Selection {
      constructor($from: ResolvedPos, $to: ResolvedPos) {
        super($from, $to);
      }
      map(doc: PMNode, mapping: Mappable): Selection {
        return new Blocks(doc.resolve(mapping.map(this.from)), doc.resolve(mapping.map(this.to)));
      }
      eq(other: Selection): boolean {
        return other instanceof Blocks && other.from === this.from && other.to === this.to;
      }
      toJSON() {
        return { type: "blocks", anchor: this.from, head: this.to };
      }
    }
    const blocksHook = {
      range: (state: EditorState) =>
        state.selection instanceof Blocks
          ? { from: state.selection.from, to: state.selection.to }
          : null,
      select: (doc: PMNode, from: number, to: number) =>
        new Blocks(doc.resolve(from), doc.resolve(to)),
    };
    const own = lydiePreset(schema, { mac: true, blocks: blocksHook });
    const { session, view } = open("a\n\nb\n\nc\n", own);
    const blocks = () => (session.state.doc.toJSON() as Json).content!;
    const select = (from: number, to: number) =>
      session.transact(
        session.state.tr.setSelection(blocksHook.select(session.state.doc, from, to)),
      );
    select(0, 6);
    view.send({ type: "key", key: "Mod-Shift-ArrowDown" });
    expect(blocks()).toEqual([p("c"), p("a"), p("b")]);
    expect(session.state.selection).toBeInstanceOf(Blocks);
    expect(
      session.state.doc.textBetween(session.state.selection.from, session.state.selection.to, "|"),
    ).toBe("a|b");
    view.send({ type: "key", key: "Mod-d" });
    expect(blocks()).toEqual([p("c"), p("a"), p("b"), p("a"), p("b")]);
    expect(session.state.selection.from).toBe(9);

    const listed = open("- a\n- b\n- c\n", own);
    const item = listed.session.state.doc.firstChild!.child(0).nodeSize;
    listed.session.transact(
      listed.session.state.tr.setSelection(
        blocksHook.select(listed.session.state.doc, 1 + item, 1 + 2 * item),
      ),
    );
    expect(listed.view.send({ type: "key", key: "Tab" }).handled).toBe(true);
    expect((listed.session.state.doc.toJSON() as Json).content![0]).toEqual(
      ul(li(p("a"), ul(li(p("b")))), li(p("c"))),
    );
    expect(listed.session.state.selection).toBeInstanceOf(Blocks);
    expect(listed.session.state.selection.$from.nodeAfter?.textContent).toBe("b");
  });
});

describe("blocks selected as blocks", () => {
  test("Escape selects the block, Shift-ArrowDown grows it, typing does nothing, Backspace removes", () => {
    const { session, view, blocks, caretIn } = editor("one\n\n- a\n- b\n\nthree\n");
    caretIn("a", 1);
    const selected = view.send({ type: "key", key: "Escape" }).selection!;
    expect(selected.blocks).toBe(true);
    expect([view.block(selected.anchor.block).text, view.block(selected.head.block).text]).toEqual([
      "a",
      "b",
    ]);
    const grown = view.send({ type: "key", key: "Shift-ArrowDown" }).selection!;
    expect(view.block(grown.head.block).text).toBe("three");
    view.send({ type: "key", key: "Shift-ArrowUp" });
    view.send({ type: "key", key: "Shift-ArrowUp" });
    expect(
      session.state.doc.textBetween(session.state.selection.from, session.state.selection.to, "|"),
    ).toBe("one|a|b");
    const { anchor, head } = view.selection!;
    view.send({ type: "edit", from: anchor, to: head, text: "x", applied: false });
    expect(blocks()[0]).toEqual(p("one"));
    expect(view.selection!.blocks).toBe(true);
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(blocks()).toEqual([p("three")]);
    view.send({ type: "key", key: "Escape" });
    // Nothing to lift: the key is still taken, so the platform does not move focus.
    expect(view.send({ type: "key", key: "Shift-Tab" }).handled).toBe(true);
    view.send({ type: "key", key: "ArrowDown" });
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(blocks()).toEqual([p()]);
    expectInStep(session, view);
  });

  test("a list item's handle selects the item: Mod-d copies it, Tab nests it, it stays selected", () => {
    const { session, view, blocks, at } = editor("- a\n- b\n- c\n");
    view.send({ type: "select", anchor: at(1, 0), head: at(1, 1), blocks: true });
    view.send({ type: "key", key: "Mod-d" });
    expect(blocks()).toEqual([ul(li(p("a")), li(p("b")), li(p("b")), li(p("c")))]);
    expect(view.send({ type: "key", key: "Tab" }).selection?.blocks).toBe(true);
    expect(blocks()).toEqual([ul(li(p("a")), li(p("b"), ul(li(p("b")))), li(p("c")))]);
    const { from, to } = session.state.selection;
    expect(session.state.doc.textBetween(from, to, "|")).toBe("b");
    expectInStep(session, view);
  });
});

describe("arrow keys an adapter sends", () => {
  test("arrows skip a closed toggle's hidden blocks", () => {
    const { view, caretIn, caret } = editor("> [!toggle]-\n> line\n>\n> hidden\n\nafter\n");
    caretIn("line", 2);
    expect(view.send({ type: "key", key: "ArrowDown" }).handled).toBe(true);
    expect(caret()).toEqual({ text: "after", offset: 0 });
    view.send({ type: "key", key: "ArrowUp" });
    expect(caret()).toEqual({ text: "line", offset: 4 });
    caretIn("line", 2);
    expect(view.send({ type: "key", key: "ArrowRight" }).handled).toBe(false);
  });

  test("ArrowDown out of the last code block or object of a container makes a line to type in", () => {
    const code = editor("> [!note]\n> ```\n> x\n> ```\n\nafter\n");
    code.caretIn("x", 1);
    code.view.send({ type: "key", key: "ArrowDown" });
    expect(code.blocks()[0]!.content!.map((block) => block.type)).toEqual([
      "codeBlock",
      "paragraph",
    ]);
    expect(code.caret()).toEqual({ text: "", offset: 0 });

    const object = editor("> [!note]\n> ![[Other]]\n\nafter\n");
    const embed = object.view.blocks.find((block) => block.type === "embed")!.key;
    object.view.send({
      type: "select",
      anchor: { block: embed, offset: 0 },
      head: { block: embed, offset: 0 },
    });
    object.view.send({ type: "key", key: "ArrowDown" });
    expect(object.blocks()[0]!.content!.map((block) => block.type)).toEqual(["embed", "paragraph"]);
    expectInStep(object.session, object.view);
  });
});

describe("what the web editor asked TipTap for", () => {
  test("callout toggles out only of a callout with the attributes given, and directive keeps its", () => {
    const { session, view, blocks, caretIn } = editor("> [!note]\n> hi\n");
    caretIn("hi");
    view.send({ type: "command", name: "callout", args: { kind: "danger" } });
    expect(blocks()).toEqual([callout("note", callout("danger", p("hi")))]);
    view.send({ type: "command", name: "callout", args: { kind: "danger" } });
    expect(blocks()).toEqual([callout("note", p("hi"))]);
    view.send({ type: "command", name: "unsetCallout" });
    expect(blocks()).toEqual([p("hi")]);
    view.send({ type: "command", name: "directive", args: { name: "aside", attrs: { id: "a" } } });
    expect(blocks()).toEqual([
      { type: "directive", attrs: { name: "aside", attrs: { id: "a" } }, content: [p("hi")] },
    ]);
    expectInStep(session, view);
  });

  test("Mod-Alt-9 asks the host for a page once, and its answer turns the line into the link", () => {
    const { session, view, blocks, caretIn, typeEach } = editor("Before\n\n## Plans\n");
    caretIn("Plans", 5);
    const asked = view.send({ type: "key", key: "Mod-Alt-9" }).requests;
    expect(asked).toEqual([
      { type: "host", name: "createSubPage", id: expect.any(String), payload: { title: "Plans" } },
    ]);
    expect(view.send({ type: "key", key: "Mod-Alt-9" }).requests).toEqual([]);
    typeEach(" soon");
    const link = {
      type: "wikiLink",
      attrs: { target: "Plans", heading: null, blockId: null, alias: null },
    };
    const id = (asked[0] as { id: string }).id;
    view.send({ type: "command", name: "respond", args: { id, value: link } });
    expect(blocks()).toEqual([p("Before"), { type: "paragraph", content: [link, text(" soon")] }]);
    expect(view.send({ type: "command", name: "respond", args: { id, value: link } }).handled).toBe(
      false,
    );
    expectInStep(session, view);
  });

  test("a page the host could not make leaves the line, and insertSubPage links at the caret", () => {
    const { view, blocks, caretIn } = editor("Plans\n");
    caretIn("Plans", 5);
    const [turn] = view.send({ type: "key", key: "Mod-Alt-9" }).requests as { id: string }[];
    view.send({ type: "command", name: "respond", args: { id: turn!.id, value: null } });
    expect(blocks()).toEqual([p("Plans")]);
    const [insert] = view.send({ type: "command", name: "insertSubPage", args: "Notes" })
      .requests as { id: string; payload: unknown }[];
    expect(insert!.payload).toEqual({ title: "Notes" });
    const link = {
      type: "wikiLink",
      attrs: { target: "Notes", heading: null, blockId: null, alias: null },
    };
    view.send({ type: "command", name: "respond", args: { id: insert!.id, value: link } });
    expect(blocks()).toEqual([{ type: "paragraph", content: [text("Plans"), link, text(" ")] }]);
  });
});

describe("the web editor's leftovers", () => {
  test("Delete before a nested list with a branching item moves its items up", () => {
    const doc = {
      type: "doc",
      content: [ul(li(p("a"), ul(li(p("b"), p("c")), li(p("d")))), li(p("e"))), p("x")],
    };
    const session = new Session({ ...preset, schema, doc, mac: true });
    const view = new ReferenceView(session);
    view.send({
      type: "select",
      anchor: { block: view.blocks[0]!.key, offset: 1 },
      head: { block: view.blocks[0]!.key, offset: 1 },
    });
    view.send({ type: "delete", direction: "forward", unit: "character" });
    expect((session.state.doc.toJSON() as Json).content).toEqual([
      ul(li(p("a")), li(p("b"), p("c")), li(p("d")), li(p("e"))),
      p("x"),
    ]);
    expect(view.selection!.head).toEqual({ block: view.blocks[0]!.key, offset: 1 });
    expectInStep(session, view);
  });

  test("the line below a container's last code block goes again when left unused", () => {
    const { session, view, blocks, caretIn } = editor("> [!note]\n> ```\n> x\n> ```\n\nafter\n");
    caretIn("x", 1);
    view.send({ type: "key", key: "ArrowDown" });
    expect(blocks()[0]!.content!.map((block) => block.type)).toEqual(["codeBlock", "paragraph"]);
    caretIn("after", 2);
    expect(blocks()[0]!.content!.map((block) => block.type)).toEqual(["codeBlock"]);
    expect(session.state.selection.$from.parent.textContent).toBe("after");
    // No undo step: undo takes back nothing of it.
    expect(view.send({ type: "key", key: "Mod-z" }).handled).toBe(false);
    caretIn("x", 1);
    view.send({ type: "key", key: "ArrowDown" });
    view.type("y");
    caretIn("after", 2);
    expect(blocks()[0]!.content!.map((block) => block.type)).toEqual(["codeBlock", "paragraph"]);
    expectInStep(session, view);
  });

  test("Shift-ArrowDown past the end of a list takes the list as a whole", () => {
    const { session, view, at } = editor("A\n\n- One\n- Two\n\nB\n");
    view.send({ type: "select", anchor: at(2, 0), head: at(2, 0), blocks: true });
    view.send({ type: "key", key: "Shift-ArrowDown" });
    const { from, to } = session.state.selection;
    expect(session.state.doc.textBetween(from, to, "|")).toBe("One|Two|B");
    expect(session.state.selection.$from.depth).toBe(0);
    view.send({ type: "key", key: "ArrowUp" });
    expect(
      session.state.doc.textBetween(session.state.selection.from, session.state.selection.to, "|"),
    ).toBe("One|Two");
    expectInStep(session, view);
  });
});

test("insertImage puts the image at the caret, in the line, and the caret after it", () => {
  const { session, view, caretIn } = editor("Before after\n");
  caretIn("Before after", 7);
  view.send({
    type: "command",
    name: "insertImage",
    args: { src: "https://a.co/i.png", alt: "A" },
  });
  expect(session.state.doc.firstChild!.toJSON()).toEqual({
    type: "paragraph",
    content: [
      { type: "text", text: "Before " },
      { type: "image", attrs: { src: "https://a.co/i.png", alt: "A", title: null } },
      { type: "text", text: "after" },
    ],
  });
  expect(session.state.selection.from).toBe(9);
  expect(view.send({ type: "command", name: "insertImage", args: {} }).handled).toBe(false);
  expectInStep(session, view);
});
