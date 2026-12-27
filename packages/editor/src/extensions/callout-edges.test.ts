import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { createLydieExtensions } from "./index";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const p = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [{ type: "text", text: value }] } : { type: "paragraph" };
const toggle = (fold: "open" | "closed", ...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold },
  content,
});
const callout = (kind: string, ...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind, title: null, fold: null },
  content,
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

// The editor with the caret in the first textblock whose text is `value`, `offset` into it.
function editorAt(content: JSONContent, value: string, offset = 0) {
  editor = new Editor({ extensions: createLydieExtensions(), content });
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found === -1 && node.isTextblock && node.textContent === value) found = pos + 1;
  });
  if (found === -1) throw new Error(`No block "${value}"`);
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, found + offset)));
  return editor;
}

function press(target: Editor, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  const { view } = target;
  return view.someProp("handleKeyDown", (f) => f(view, event)) ?? false;
}

// Without the empty paragraph TipTap keeps after a last block that is not one (its trailing node).
function blocks(target: Editor): JSONContent[] {
  const content = (target.getJSON() as JSONContent).content ?? [];
  const last = content.at(-1);
  const trailing = content.length > 1 && last?.type === "paragraph" && !last.content;
  return trailing ? content.slice(0, -1) : content;
}

function caret(target: Editor) {
  const { $from } = target.state.selection;
  return { text: $from.parent.textContent, offset: $from.parentOffset };
}

describe("Backspace after a callout", () => {
  it("removes an empty line between two toggles and keeps them apart", () => {
    const target = editorAt(
      doc(toggle("open", p("A"), p("a1")), p(), toggle("open", p("B"), p("b1"))),
      "",
    );
    press(target, "Backspace");
    expect(blocks(target)).toEqual([
      toggle("open", p("A"), p("a1")),
      toggle("open", p("B"), p("b1")),
    ]);
    expect(caret(target)).toEqual({ text: "a1", offset: 2 });
  });

  it("joins the text to a closed toggle's line, not to its hidden blocks", () => {
    const target = editorAt(doc(toggle("closed", p("A"), p("a1")), p("x"), p("y")), "x");
    press(target, "Backspace");
    expect(blocks(target)).toEqual([toggle("closed", p("Ax"), p("a1")), p("y")]);
    expect(caret(target)).toEqual({ text: "Ax", offset: 1 });
  });

  it("lifts the first line out of a callout below a callout instead of joining them", () => {
    const target = editorAt(doc(callout("note", p("n")), callout("warning", p("w"), p("w2"))), "w");
    press(target, "Backspace");
    expect(blocks(target)).toEqual([callout("note", p("n")), p("w"), callout("warning", p("w2"))]);
  });
});

describe("Delete at a callout's edge", () => {
  it("unwraps the toggle below the end of a toggle instead of joining them", () => {
    const target = editorAt(
      doc(toggle("open", p("A"), p("a1")), toggle("open", p("B"), p("b1"))),
      "a1",
      2,
    );
    press(target, "Delete");
    expect(blocks(target)).toEqual([toggle("open", p("A"), p("a1")), p("B"), p("b1")]);
    expect(caret(target)).toEqual({ text: "a1", offset: 2 });
  });

  it("at the end of a closed toggle's line pulls up the next line, not a hidden one", () => {
    const target = editorAt(doc(toggle("closed", p("A"), p("a1")), p("x"), p("y")), "A", 1);
    press(target, "Delete");
    expect(blocks(target)).toEqual([toggle("closed", p("Ax"), p("a1")), p("y")]);
    expect(caret(target)).toEqual({ text: "Ax", offset: 1 });
  });

  it("before a toggle unwraps it rather than make its second block the line", () => {
    const target = editorAt(doc(p("x"), toggle("open", p("B"), p("b1"))), "x", 1);
    press(target, "Delete");
    expect(blocks(target)).toEqual([p("x"), p("B"), p("b1")]);
  });
});
