import { afterEach, describe, expect, it } from "bun:test";

import { Editor, isMacOS } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";

import { markActions } from "../formatting";
import { BlockSelection } from "./block-selection";
import { createLydieExtensions } from "./index";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const text = (value: string, marks?: string[]): JSONContent =>
  marks
    ? { type: "text", text: value, marks: marks.map((type) => ({ type })) }
    : { type: "text", text: value };
const p = (...content: JSONContent[]): JSONContent =>
  content.length ? { type: "paragraph", content } : { type: "paragraph" };
const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

function createEditor(content: JSONContent = doc(p())) {
  editor = new Editor({ extensions: createLydieExtensions(), content });
  editor.commands.focus("end");
  return editor;
}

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

function press(target: Editor, shortcut: string) {
  const parts = shortcut.split(/-(?!$)/);
  const mod = parts.includes("Mod");
  const event = new KeyboardEvent("keydown", {
    key: parts.at(-1)!,
    metaKey: mod && isMacOS(),
    ctrlKey: mod && !isMacOS(),
    shiftKey: parts.includes("Shift"),
    bubbles: true,
    cancelable: true,
  });
  const { view } = target;
  return view.someProp("handleKeyDown", (f) => f(view, event)) ?? false;
}

const bold = markActions.find((action) => action.id === "bold")!;

const blocks = (target: Editor) => (target.getJSON() as JSONContent).content ?? [];

// Plume's preset as it reaches this editor: each case is a key, rule or paste that must get past
// TipTap's own handlers. The rules themselves are tested in @lydie/plume.
describe("the preset inside TipTap", () => {
  it("leaves a link behind on Return, whose mark this schema makes inclusive", () => {
    const link = { type: "link", attrs: { href: "https://a.co" } };
    const target = createEditor(doc(p({ type: "text", text: "li", marks: [link] })));
    press(target, "Enter");
    type(target, "y");
    expect(blocks(target)[1]).toEqual(p(text("y")));
  });

  it("goes on typing after an image made from Markdown, not over it", () => {
    const target = createEditor();
    type(target, "![Pic](https://a.co/i.png)");
    type(target, "next");
    expect(blocks(target).map((block) => block.type)).toContain("image");
    expect(target.state.doc.textContent).toBe("next");
  });

  it("takes only the rule back on Mod-z right after it, leaving what was typed", () => {
    const target = createEditor();
    type(target, "# ");
    press(target, "Mod-z");
    expect(blocks(target)).toEqual([p(text("# "))]);
  });

  it("runs rules that end in a newline on Return", () => {
    const target = createEditor();
    type(target, "```ts");
    press(target, "Enter");
    expect(blocks(target)[0]).toEqual({ type: "codeBlock", attrs: { language: "ts" } });
  });

  it("leaves Markdown typed in inline code as text", () => {
    const target = createEditor(doc(p(text("a", ["code"]))));
    type(target, " **b**");
    expect(blocks(target)[0]).toEqual(p(text("a **b**", ["code"])));
  });

  it("links the selection a plain-text URL is pasted over", () => {
    const target = createEditor(doc(p(text("word"))));
    target.commands.setTextSelection({ from: 1, to: 5 });
    target.view.pasteText("https://example.com");
    expect(blocks(target)[0]).toEqual(
      p({
        type: "text",
        text: "word",
        marks: [{ type: "link", attrs: { href: "https://example.com", title: null } }],
      }),
    );
  });

  it("leaves the arrows to an open menu, also right above a closed toggle", () => {
    const toggle = { type: "callout", attrs: { kind: "toggle", title: null, fold: "closed" } };
    const target = createEditor(doc(p(), { ...toggle, content: [p(), p(text("under"))] }));
    target.commands.setTextSelection(3 + 1);
    type(target, "/");
    const { from } = target.state.selection;
    press(target, "ArrowDown");
    expect(target.state.selection.from).toBe(from);
  });

  it("Mod-b on a partly bold selection makes all of it bold", () => {
    const target = createEditor(doc(p(text("ab", ["bold"]), text("cd"))));
    target.commands.setTextSelection({ from: 1, to: 5 });
    expect(bold.isActive(target)).toBe(false);
    press(target, "Mod-b");
    expect(blocks(target)[0]).toEqual(p(text("abcd", ["bold"])));
    expect(bold.isActive(target)).toBe(true);
  });

  it("Shift-Return in a code block leaves it", () => {
    const target = createEditor(doc({ type: "codeBlock", content: [text("x")] }));
    press(target, "Shift-Enter");
    expect(blocks(target)[0]).toEqual({
      type: "codeBlock",
      attrs: { language: null },
      content: [text("x")],
    });
    expect(target.state.selection.$from.parent.type.name).toBe("paragraph");
  });

  it("Return keeps the marks the line ends with for the next line", () => {
    const target = createEditor(doc(p(text("ab", ["bold"]))));
    press(target, "Enter");
    type(target, "x");
    expect(blocks(target)[1]).toEqual(p(text("x", ["bold"])));
  });

  it("taking a rule back also removes the paragraph appended after it", () => {
    const target = createEditor();
    type(target, "- ");
    press(target, "Backspace");
    expect(blocks(target)).toEqual([p(text("- "))]);
  });
});

// Where the preset first differed from what TipTap and ProseMirror did, and now does the same.
describe("as TipTap and ProseMirror did", () => {
  it("plain text pasted over several lines drops its blank lines", () => {
    const target = createEditor();
    target.view.pasteText("one\n\ntwo");
    expect(blocks(target)).toEqual([p(text("one")), p(text("two"))]);
  });

  it("plain text pasted over several lines takes the marks at the caret", () => {
    const target = createEditor(doc(p(text("ab", ["bold"]))));
    target.view.pasteText("x\ny");
    expect(blocks(target)).toEqual([p(text("abx", ["bold"])), p(text("y", ["bold"]))]);
  });

  it("Shift-Tab on selected blocks with nothing to lift is still taken", () => {
    const target = createEditor(doc(p(text("a")), p(text("b"))));
    target.view.dispatch(
      target.state.tr.setSelection(BlockSelection.create(target.state.doc, 0, 6)),
    );
    expect(press(target, "Shift-Tab")).toBe(true);
  });
});
