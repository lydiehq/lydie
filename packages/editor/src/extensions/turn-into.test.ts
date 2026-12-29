import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { getActiveBlockType, getBlockTypeLabel } from "../formatting";
import { blockMenuFor } from "../react/block-menu";
import { createLydieExtensions } from "./index";
import { turnIntoTargets, turnIntoTypeOf } from "./turn-into";
import type { TurnIntoType } from "./turn-into";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const text = (value: string, marks?: JSONContent["marks"]): JSONContent =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };
const p = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const h = (level: number, value: string): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const li = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
const ul = (...items: JSONContent[]): JSONContent => ({ type: "bulletList", content: items });
const ol = (start: number, ...items: JSONContent[]): JSONContent => ({
  type: "orderedList",
  attrs: { start },
  content: items,
});
const toggle = (fold: "open" | "closed", ...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold },
  content,
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

function createEditor(content: JSONContent) {
  editor = new Editor({ extensions: createLydieExtensions({ placeholder: "Write" }), content });
  return editor;
}

// Without the empty paragraph TipTap keeps after a last block that is not one (its trailing node).
function blocks(target: Editor): JSONContent[] {
  const content = (target.getJSON() as JSONContent).content ?? [];
  const last = content.at(-1);
  const trailing = content.length > 1 && last?.type === "paragraph" && !last.content;
  return trailing ? content.slice(0, -1) : content;
}

// The caret inside the first textblock whose text is `value`.
function caretIn(target: Editor, value: string, offset = 0) {
  let found = -1;
  target.state.doc.descendants((node, pos) => {
    if (found === -1 && node.isTextblock && node.textContent === value) found = pos + 1;
  });
  if (found === -1) throw new Error(`No block "${value}"`);
  target.view.dispatch(
    target.state.tr.setSelection(TextSelection.create(target.state.doc, found + offset)),
  );
}

function turn(content: JSONContent, at: string, type: TurnIntoType) {
  const target = createEditor(content);
  caretIn(target, at);
  expect(target.commands.turnInto(type)).toBe(true);
  return target;
}

// Types like a user: each character goes through the input-rule plugin first.
function type(target: Editor, value: string) {
  for (const char of value) {
    const { view } = target;
    const { from, to } = view.state.selection;
    const handled = view.someProp("handleTextInput", (f) =>
      f(view, from, to, char, () => view.state.tr.insertText(char, from, to)),
    );
    if (!handled) view.dispatch(view.state.tr.insertText(char, from, to));
  }
}

function press(target: Editor, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  const { view } = target;
  return view.someProp("handleKeyDown", (f) => f(view, event)) ?? false;
}

describe("turnInto", () => {
  it("turns text into headings and back, keeping its formatting", () => {
    const bold = { type: "paragraph", content: [text("big", [{ type: "bold" }])] };
    const target = turn(doc(bold), "big", "heading2");
    expect(blocks(target)).toEqual([
      { type: "heading", attrs: { level: 2 }, content: [text("big", [{ type: "bold" }])] },
    ]);
    expect(target.commands.turnInto("paragraph")).toBe(true);
    expect(blocks(target)).toEqual([bold]);
  });

  it("takes a list item out of its list, which splits around it", () => {
    const target = turn(doc(ul(li(p("a")), li(p("b")), li(p("c")))), "b", "heading1");
    expect(blocks(target)).toEqual([ul(li(p("a"))), h(1, "b"), ul(li(p("c")))]);
  });

  it("keeps an ordered list's numbering after the item that left", () => {
    const target = turn(doc(ol(1, li(p("a")), li(p("b")), li(p("c")))), "b", "paragraph");
    expect(blocks(target)).toEqual([ol(1, li(p("a"))), p("b"), ol(3, li(p("c")))]);
  });

  it("turns one item into another kind of list, and joins a list of its kind beside it", () => {
    const target = turn(doc(ul(li(p("a"))), p("b")), "b", "bulletList");
    expect(blocks(target)).toEqual([ul(li(p("a")), li(p("b")))]);
    const tasks = turn(doc(ul(li(p("a")), li(p("b")))), "b", "taskList");
    expect(blocks(tasks)).toEqual([
      ul(li(p("a"))),
      {
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: false }, content: [p("b")] }],
      },
    ]);
  });

  it("brings a list item's nested blocks along", () => {
    const target = turn(doc(ul(li(p("parent"), ul(li(p("child")))))), "parent", "toggle");
    expect(blocks(target)).toEqual([toggle("open", p("parent"), ul(li(p("child"))))]);
  });

  it("makes toggles and toggle headings, closed when nothing is under the line", () => {
    const target = turn(doc(p("line")), "line", "toggleHeading2");
    expect(blocks(target)).toEqual([toggle("closed", h(2, "line"))]);
    expect(turnIntoTypeOf(target.state.doc.firstChild!)).toBe("toggleHeading2");
    // A toggle heading back to a toggle list keeps it closed.
    caretIn(target, "line");
    target.commands.turnInto("toggle");
    expect(blocks(target)).toEqual([toggle("closed", p("line"))]);
  });

  it("unwraps a toggle into its line and the blocks under it", () => {
    const target = turn(doc(toggle("open", p("line"), p("under"))), "line", "heading3");
    expect(blocks(target)).toEqual([h(3, "line"), p("under")]);
  });

  it("turns code into text line by line, and text into code", () => {
    const code: JSONContent = {
      type: "codeBlock",
      attrs: { language: null },
      content: [text("a\nb")],
    };
    const target = turn(doc(code), "a\nb", "paragraph");
    expect(blocks(target)).toEqual([
      { type: "paragraph", content: [text("a"), { type: "hardBreak" }, text("b")] },
    ]);
    target.commands.turnInto("codeBlock");
    expect(blocks(target)).toEqual([code]);
  });

  it("wraps blocks across the selection in one quote or list", () => {
    const target = createEditor(doc(p("a"), p("b"), p("c")));
    const { doc: d } = target.state;
    target.view.dispatch(target.state.tr.setSelection(TextSelection.create(d, 2, 6)));
    target.commands.turnInto("blockquote");
    expect(blocks(target)).toEqual([{ type: "blockquote", content: [p("a"), p("b")] }, p("c")]);
  });

  it("does nothing to blocks that cannot turn, or that already are the kind", () => {
    const target = createEditor(doc(h(1, "same"), { type: "horizontalRule" }));
    caretIn(target, "same");
    expect(target.commands.turnInto("heading1")).toBe(false);
    expect(target.commands.turnInto("paragraph", { from: 6, to: 7 })).toBe(false);
  });

  it("a caret in a list item's line stands for the item", () => {
    const target = createEditor(doc(ul(li(p("a"), p("more")))));
    caretIn(target, "a");
    const range = turnIntoTargets(target.state)!;
    expect(target.state.doc.nodeAt(range.from)?.type.name).toBe("listItem");
    // The second block of an item is a block of its own.
    caretIn(target, "more");
    const inner = turnIntoTargets(target.state)!;
    expect(target.state.doc.nodeAt(inner.from)?.type.name).toBe("paragraph");
  });

  it("is one undo step", () => {
    const target = turn(doc(ul(li(p("a")), li(p("b")))), "b", "heading1");
    target.commands.undo();
    expect(blocks(target)).toEqual([ul(li(p("a")), li(p("b")))]);
  });
});

describe("toggles", () => {
  it("Enter at the end of a closed toggle starts the next toggle", () => {
    const target = createEditor(doc(toggle("closed", p("one"), p("hidden"))));
    caretIn(target, "one", 3);
    expect(press(target, "Enter")).toBe(true);
    expect(blocks(target)).toEqual([
      toggle("closed", p("one"), p("hidden")),
      toggle("closed", p()),
    ]);
    expect(target.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(target.state.selection.from).toBe(target.state.doc.firstChild!.nodeSize + 2);
  });

  it("Enter in the middle of a closed toggle heading carries the rest into a paragraph", () => {
    const target = createEditor(doc(toggle("closed", h(2, "onetwo"))));
    caretIn(target, "onetwo", 3);
    press(target, "Enter");
    expect(blocks(target)).toEqual([toggle("closed", h(2, "one")), p("two")]);
  });

  it("Enter in an open toggle's line goes on inside it", () => {
    const target = createEditor(doc(toggle("open", p("one"))));
    caretIn(target, "one", 3);
    target.commands.enter();
    expect(blocks(target)).toEqual([toggle("open", p("one"), p())]);
  });

  it("Enter in the middle of an open toggle's line splits it inside the toggle", () => {
    const target = createEditor(doc(toggle("open", p("onetwo"), p("under"))));
    caretIn(target, "onetwo", 3);
    press(target, "Enter");
    expect(blocks(target)).toEqual([toggle("open", p("one"), p("two"), p("under"))]);
  });

  describe("Enter at the start of a toggle's line moves the toggle down a line", () => {
    const cases: [string, JSONContent, JSONContent[]][] = [
      [
        "closed toggle",
        doc(toggle("closed", p("line"), p("hidden"))),
        [toggle("closed", p()), toggle("closed", p("line"), p("hidden"))],
      ],
      [
        "open toggle",
        doc(p("before"), toggle("open", p("line"), p("under"))),
        [p("before"), toggle("closed", p()), toggle("open", p("line"), p("under"))],
      ],
      [
        "toggle heading",
        doc(toggle("closed", h(2, "line"), p("hidden"))),
        [p(), toggle("closed", h(2, "line"), p("hidden"))],
      ],
      [
        "nested toggle",
        doc(toggle("open", p("outer"), toggle("closed", p("line"), p("hidden")))),
        [
          toggle(
            "open",
            p("outer"),
            toggle("closed", p()),
            toggle("closed", p("line"), p("hidden")),
          ),
        ],
      ],
    ];
    for (const [name, content, expected] of cases) {
      it(name, () => {
        const target = createEditor(content);
        caretIn(target, "line");
        expect(press(target, "Enter")).toBe(true);
        expect(blocks(target)).toEqual(expected);
        const { $from } = target.state.selection;
        expect($from.parent.textContent).toBe("line");
        expect($from.parentOffset).toBe(0);
      });
    }
  });

  it("Enter in an empty toggle turns it into text", () => {
    const target = createEditor(doc(toggle("closed", p())));
    caretIn(target, "");
    press(target, "Enter");
    expect(blocks(target)).toEqual([p()]);
  });

  it("Backspace at the start of the line unwraps the toggle", () => {
    const target = createEditor(doc(toggle("open", h(1, "title"), p("body"))));
    caretIn(target, "title");
    expect(press(target, "Backspace")).toBe(true);
    expect(blocks(target)).toEqual([h(1, "title"), p("body")]);
  });

  it("keeps the caret out of a closed toggle's hidden blocks", () => {
    const target = createEditor(doc(toggle("open", p("line"), p("inside")), p("after")));
    caretIn(target, "inside", 2);
    target.commands.setFold(0, "closed");
    // The caret went to the end of the line.
    expect(target.state.selection.$from.parent.textContent).toBe("line");
    expect(target.state.selection.from).toBe(2 + "line".length);
    // ArrowRight at the end of the line skips the hidden blocks.
    expect(press(target, "ArrowRight")).toBe(true);
    expect(target.state.selection.$from.parent.textContent).toBe("after");
  });

  it("`# ` at the start of a toggle's line makes a toggle heading, as Notion does", () => {
    const empty = createEditor(doc(toggle("closed", p())));
    caretIn(empty, "");
    type(empty, "# ");
    expect(blocks(empty)).toEqual([toggle("closed", { type: "heading", attrs: { level: 1 } })]);
    empty.destroy();
    const filled = createEditor(doc(toggle("closed", p("line"))));
    caretIn(filled, "line");
    type(filled, "# ");
    expect(blocks(filled)).toEqual([toggle("closed", h(1, "line"))]);
  });

  it("Mod-Alt-7 on a toggle's line unwraps it whole", () => {
    const target = createEditor(doc(toggle("open", p("line"), p("body"))));
    caretIn(target, "line");
    target.commands.toggleFoldableCallout();
    expect(blocks(target)).toEqual([p("line"), p("body")]);
  });
});

describe("below the last block of a container", () => {
  const cell = (type: string, value: string): JSONContent => ({ type, content: [p(value)] });
  const table: JSONContent = {
    type: "table",
    content: [
      { type: "tableRow", content: [cell("tableHeader", "h1"), cell("tableHeader", "h2")] },
      { type: "tableRow", content: [cell("tableCell", "a"), cell("tableCell", "b")] },
    ],
  };
  const code: JSONContent = { type: "codeBlock", attrs: { language: null }, content: [text("x")] };
  const embed: JSONContent = { type: "embed", attrs: { target: "Page" } };
  const quote = (...content: JSONContent[]): JSONContent => ({ type: "blockquote", content });

  // Through the schema: tables and embeds gain their default attributes.
  const same = (target: Editor, expected: JSONContent[]) =>
    expect(target.state.doc.toJSON()).toEqual(
      target.schema.nodeFromJSON(doc(...expected)).toJSON(),
    );

  // happy-dom has no layout: every caret is on its textblock's last line.
  function editorAt(content: JSONContent, at: string, offset: number) {
    const target = createEditor(content);
    target.view.endOfTextblock = () => true;
    caretIn(target, at, offset);
    return target;
  }

  const cases: [string, JSONContent, string, number, string, JSONContent[]][] = [
    [
      "ArrowDown from any cell of a table's last row",
      doc(toggle("open", p("line"), table), p("after")),
      "a",
      0,
      "ArrowDown",
      [toggle("open", p("line"), table, p()), p("after")],
    ],
    [
      "ArrowRight at the end of a table's last cell",
      doc(quote(p("q"), table), p("after")),
      "b",
      1,
      "ArrowRight",
      [quote(p("q"), table, p()), p("after")],
    ],
    [
      "ArrowRight at the end of a code block",
      doc(toggle("open", p("line"), code), p("after")),
      "x",
      1,
      "ArrowRight",
      [toggle("open", p("line"), code, p()), p("after")],
    ],
    [
      "ArrowDown from a closed toggle's line",
      doc(toggle("open", p("line"), toggle("closed", p("inner"), p("hidden"))), p("after")),
      "inner",
      5,
      "ArrowDown",
      [toggle("open", p("line"), toggle("closed", p("inner"), p("hidden")), p()), p("after")],
    ],
  ];
  for (const [name, content, at, offset, key, expected] of cases) {
    it(`${name} stops in a new paragraph inside the container`, () => {
      const target = editorAt(content, at, offset);
      expect(press(target, key)).toBe(true);
      same(target, expected);
      const { $from } = target.state.selection;
      expect($from.parent.type.name).toBe("paragraph");
      expect($from.node(1).type.name).toBe(expected[0]!.type!);
      expect($from.depth).toBe(2);
    });
  }

  it("ArrowDown from a selected embed stops below it", () => {
    const target = createEditor(doc(toggle("open", p("line"), embed), p("after")));
    target.commands.setNodeSelection(1 + "line".length + 2);
    expect(press(target, "ArrowDown")).toBe(true);
    same(target, [toggle("open", p("line"), embed, p()), p("after")]);
  });

  it("goes to the next block inside the container when the table is not last", () => {
    const content = doc(toggle("open", p("line"), table, p("next")), p("after"));
    const target = editorAt(content, "b", 1);
    press(target, "ArrowDown");
    same(target, content.content!);
    expect(target.state.selection.$from.parent.textContent).toBe("next");
  });

  it("removes the paragraph when the caret leaves it unused, and keeps it once typed in", () => {
    const content = doc(toggle("open", p("line"), table), p("after"));
    const left = editorAt(content, "b", 1);
    press(left, "ArrowDown");
    caretIn(left, "after");
    same(left, content.content!);
    // Neither the paragraph nor its removal was an undo step.
    expect(left.can().undo()).toBe(false);
    left.destroy();

    const typed = editorAt(content, "b", 1);
    press(typed, "ArrowDown");
    type(typed, "new");
    caretIn(typed, "after");
    same(typed, [toggle("open", p("line"), table, p("new")), p("after")]);
  });

  it("a click below the last block inside the container stops there too", () => {
    const target = createEditor(doc(toggle("open", p("line"), table), p("after")));
    const tablePos = 1 + "line".length + 2;
    const box = (top: number, bottom: number) => () => new DOMRect(0, top, 600, bottom - top);
    (target.view.nodeDOM(0) as HTMLElement).getBoundingClientRect = box(0, 140);
    (target.view.nodeDOM(tablePos) as HTMLElement).getBoundingClientRect = box(30, 120);
    const click = (y: number) => {
      const at = { clientX: 40, clientY: y };
      document.dispatchEvent(new MouseEvent("mousedown", at));
      const event = new MouseEvent("click", at);
      return (
        target.view.someProp("handleClick", (f) => f(target.view, tablePos + 5, event)) ?? false
      );
    };
    // On the table itself: left alone.
    expect(click(100)).toBe(false);
    expect(click(125)).toBe(true);
    same(target, [toggle("open", p("line"), table, p()), p("after")]);
    expect(target.state.selection.$from.depth).toBe(2);
  });
});

describe("block menu", () => {
  const embed: JSONContent = { type: "embed", attrs: { target: "Tasks.base" } };

  it("deletes an embedded collection, which offers nothing to turn into", () => {
    const target = createEditor(doc(p("before"), embed, p("after")));
    const pos = target.state.doc.firstChild!.nodeSize;
    const menu = blockMenuFor(target, pos)!;
    expect(menu.embed).toBe("Tasks.base");
    expect(menu.turnInto).toEqual([]);
    menu.actions.find((a) => a.id === "delete")!.onAction();
    expect(blocks(target)).toEqual([p("before"), p("after")]);
  });

  it("turns the block it was opened for, wherever the caret is", () => {
    const target = createEditor(doc(p("one"), p("two")));
    caretIn(target, "one");
    const pos = target.state.doc.firstChild!.nodeSize;
    const menu = blockMenuFor(target, pos)!;
    expect(menu.turnInto.find((o) => o.isSelected)?.id).toBe("paragraph");
    menu.turnInto.find((o) => o.id === "toggleHeading1")!.onAction();
    expect(blocks(target)).toEqual([p("one"), toggle("closed", h(1, "two"))]);
  });

  it("duplicates and moves the block", () => {
    const target = createEditor(doc(ul(li(p("a")), li(p("b")))));
    // The second item.
    const pos = 1 + target.state.doc.firstChild!.firstChild!.nodeSize;
    const menu = blockMenuFor(target, pos)!;
    expect(menu.label).toBe("Bulleted list");
    expect(menu.actions.find((a) => a.id === "move-down")!.isDisabled).toBe(true);
    menu.actions.find((a) => a.id === "move-up")!.onAction();
    expect(blocks(target)).toEqual([ul(li(p("b")), li(p("a")))]);
    blockMenuFor(target, 1)!
      .actions.find((a) => a.id === "duplicate")!
      .onAction();
    expect(blocks(target)).toEqual([ul(li(p("b")), li(p("b")), li(p("a")))]);
  });

  it("deleting a list's only item removes the list", () => {
    const target = createEditor(doc(p("x"), ul(li(p("only")))));
    const pos = target.state.doc.firstChild!.nodeSize + 1;
    blockMenuFor(target, pos)!
      .actions.find((a) => a.id === "delete")!
      .onAction();
    expect(blocks(target)).toEqual([p("x")]);
  });
});

describe("block type control", () => {
  // A text selection from the start of `from`'s block to the end of `to`'s.
  function select(target: Editor, from: string, to: string) {
    const starts: Record<string, number> = {};
    target.state.doc.descendants((node, pos) => {
      if (node.isTextblock) starts[node.textContent] ??= pos + 1;
    });
    const anchor = starts[from]!;
    const head = starts[to]! + to.length;
    target.view.dispatch(
      target.state.tr.setSelection(TextSelection.create(target.state.doc, anchor, head)),
    );
  }

  it("names one kind for blocks of one kind", () => {
    const target = createEditor(doc(toggle("closed", p("a")), toggle("closed", p("b"))));
    select(target, "a", "b");
    expect(getActiveBlockType(target).id).toBe("toggle");
    expect(getBlockTypeLabel(target)).toBe("Toggle list");
  });

  it.each([
    [
      "a toggle list and a toggle heading",
      doc(toggle("closed", p("a")), toggle("closed", h(1, "b"))),
      "toggle",
    ],
    ["text and a heading", doc(p("a"), h(1, "b")), "paragraph"],
    ["a heading and text", doc(h(2, "a"), p("b")), "heading2"],
    ["a list and text", doc(ul(li(p("a"))), p("b")), "bulletList"],
  ])(
    "says Multiple types for %s and checks the first block's kind, as Notion",
    (_name, content, first) => {
      const target = createEditor(content);
      select(target, "a", "b");
      expect(getBlockTypeLabel(target)).toBe("Multiple types");
      expect(getActiveBlockType(target).id).toBe(first);
    },
  );
});
