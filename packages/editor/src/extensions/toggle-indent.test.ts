import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";

import { createLydieExtensions } from "./index";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const text = (value: string): JSONContent => ({ type: "text", text: value });
const p = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const li = (value: string): JSONContent => ({ type: "listItem", content: [p(value)] });
const ul = (...items: JSONContent[]): JSONContent => ({ type: "bulletList", content: items });
const ol = (...items: JSONContent[]): JSONContent => ({
  type: "orderedList",
  attrs: { start: 1 },
  content: items,
});
const quote = (...content: JSONContent[]): JSONContent => ({ type: "blockquote", content });
const code = (value: string): JSONContent => ({
  type: "codeBlock",
  attrs: { language: null },
  content: [text(value)],
});
const toggle = (fold: "open" | "closed", ...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold },
  content,
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

function createEditor(content: JSONContent) {
  editor = new Editor({ extensions: createLydieExtensions(), content });
  return editor;
}

// Without the empty paragraph TipTap keeps after a last block that is not one (its trailing node).
function blocks(target: Editor): JSONContent[] {
  const content = (target.getJSON() as JSONContent).content ?? [];
  const last = content.at(-1);
  const trailing = content.length > 1 && last?.type === "paragraph" && !last.content;
  return trailing ? content.slice(0, -1) : content;
}

// The position just inside the first textblock whose text is `value`.
function posOf(target: Editor, value: string) {
  let found = -1;
  target.state.doc.descendants((node, pos) => {
    if (found === -1 && node.isTextblock && node.textContent === value) found = pos + 1;
  });
  if (found === -1) throw new Error(`No block "${value}"`);
  return found;
}

function caretIn(target: Editor, value: string, offset = 0) {
  const pos = posOf(target, value) + offset;
  target.view.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, pos)));
}

function press(target: Editor, key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  const { view } = target;
  return view.someProp("handleKeyDown", (f) => f(view, event)) ?? false;
}

// Types like a user: each character goes through the input-rule plugins first.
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

const caretText = (target: Editor) => target.state.selection.$from.parent.textContent;

describe("Tab after a toggle", () => {
  // Notion's flow: Enter on a toggle's line, Backspace the new toggle into text, Tab it into the
  // toggle above and go on typing there.
  it("Enter, Backspace, Tab puts the new line inside a closed toggle, which opens", () => {
    const target = createEditor(doc(toggle("closed", p("Title"))));
    caretIn(target, "Title", 5);
    press(target, "Enter");
    expect(blocks(target)).toEqual([toggle("closed", p("Title")), toggle("closed", p())]);
    press(target, "Backspace");
    expect(blocks(target)).toEqual([toggle("closed", p("Title")), p()]);
    expect(press(target, "Tab")).toBe(true);
    type(target, "body");
    expect(blocks(target)).toEqual([toggle("open", p("Title"), p("body"))]);
  });

  it("moves the block to the end of an open toggle, the caret where it was in it", () => {
    const target = createEditor(doc(toggle("open", p("line"), p("first")), p("second"), p("x")));
    caretIn(target, "second", 3);
    expect(press(target, "Tab")).toBe(true);
    expect(blocks(target)).toEqual([toggle("open", p("line"), p("first"), p("second")), p("x")]);
    expect(caretText(target)).toBe("second");
    expect(target.state.selection.$from.parentOffset).toBe(3);
  });

  it("nests a toggle in the toggle before it, with its blocks", () => {
    const inner = toggle("open", p("inner"), p("under"));
    const target = createEditor(doc(toggle("closed", p("outer")), inner));
    caretIn(target, "inner");
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("outer"), inner)]);
  });

  it("moves a quote whole when the caret is on its first line", () => {
    const target = createEditor(doc(toggle("open", p("line")), quote(p("q1"), p("q2"))));
    caretIn(target, "q1");
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line"), quote(p("q1"), p("q2")))]);
  });

  it("moves every block of a selection that starts after the toggle", () => {
    const target = createEditor(doc(toggle("open", p("line")), p("a"), p("b"), p("c")));
    const { doc: d } = target.state;
    target.view.dispatch(
      target.state.tr.setSelection(TextSelection.create(d, posOf(target, "a"), posOf(target, "b"))),
    );
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line"), p("a"), p("b")), p("c")]);
    expect(
      target.state.doc.textBetween(target.state.selection.from, target.state.selection.to),
    ).toBe("a");
  });

  it("moves a selected block and keeps it selected", () => {
    const target = createEditor(doc(toggle("closed", p("line")), p("a"), p("b")));
    const pos = posOf(target, "a") - 1;
    target.view.dispatch(target.state.tr.setSelection(NodeSelection.create(target.state.doc, pos)));
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line"), p("a")), p("b")]);
    const { selection } = target.state;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect((selection as NodeSelection).node.textContent).toBe("a");
  });

  it("moves a list's first item into a list of its kind, joining one the toggle ends with", () => {
    const target = createEditor(doc(toggle("open", p("line")), ul(li("a"), li("b"))));
    caretIn(target, "a");
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line"), ul(li("a"))), ul(li("b"))]);
    caretIn(target, "b");
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line"), ul(li("a"), li("b")))]);
    expect(caretText(target)).toBe("b");
  });

  it("leaves a later list item to nest under the item above", () => {
    const target = createEditor(doc(toggle("open", p("line")), ol(li("a"), li("b"))));
    caretIn(target, "b");
    press(target, "Tab");
    expect(blocks(target)).toEqual([
      toggle("open", p("line")),
      ol({ type: "listItem", content: [p("a"), ol(li("b"))] }),
    ]);
  });

  it("keeps Tab as text in a code block after a toggle", () => {
    const target = createEditor(doc(toggle("open", p("line")), code("x")));
    caretIn(target, "x");
    press(target, "Tab");
    expect(blocks(target)).toEqual([toggle("open", p("line")), code("\tx")]);
  });

  it("is one undo step", () => {
    const target = createEditor(doc(toggle("closed", p("line")), p("a")));
    caretIn(target, "a");
    press(target, "Tab");
    target.commands.undo();
    expect(blocks(target)).toEqual([toggle("closed", p("line")), p("a")]);
  });
});

describe("Shift-Tab in a toggle", () => {
  it("moves the block out to just after the toggle, the blocks around it staying", () => {
    const target = createEditor(doc(toggle("open", p("line"), p("a"), p("b"), p("c")), p("x")));
    caretIn(target, "b", 1);
    expect(press(target, "Tab", true)).toBe(true);
    expect(blocks(target)).toEqual([toggle("open", p("line"), p("a"), p("c")), p("b"), p("x")]);
    expect(caretText(target)).toBe("b");
    expect(target.state.selection.$from.parentOffset).toBe(1);
  });

  it("brings a nested toggle out whole when the caret is on its line", () => {
    const inner = toggle("closed", p("inner"), p("hidden"));
    const target = createEditor(doc(toggle("open", p("outer"), inner)));
    caretIn(target, "inner");
    press(target, "Tab", true);
    expect(blocks(target)).toEqual([toggle("open", p("outer")), inner]);
  });

  it("leaves the toggle's own line and its list items to the indent handler", () => {
    const content = doc(toggle("open", p("line"), ul(li("a"))));
    const target = createEditor(content);
    caretIn(target, "line");
    expect(press(target, "Tab", true)).toBe(false);
    caretIn(target, "a");
    press(target, "Tab", true);
    expect(blocks(target)).toEqual([toggle("open", p("line"), p("a"))]);
  });
});
