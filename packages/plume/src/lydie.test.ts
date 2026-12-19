// The web editor's behaviour (@lydie/editor's extension tests) on Lydie's Markdown schema, where a
// fold is "+" or "-" rather than "open" or "closed".
import { describe, expect, test } from "bun:test";

import { expectInStep, open } from "../test/open";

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
  const blocks = () => (session.state.doc.toJSON() as Json).content!;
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

test("a URL typed before a space becomes a link, without the full stop after it", () => {
  const { blocks, typeEach } = editor("\n");
  typeEach("see https://lydie.co. ");
  expect(blocks()[0]!.content).toEqual([
    text("see "),
    {
      ...text("https://lydie.co"),
      marks: [{ type: "link", attrs: { href: "https://lydie.co", title: null } }],
    },
    text(". "),
  ]);
});
