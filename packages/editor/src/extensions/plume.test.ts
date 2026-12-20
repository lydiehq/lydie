import { afterEach, describe, expect, it } from "bun:test";

import { Editor, isMacOS } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";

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

const blocks = (target: Editor) => (target.getJSON() as JSONContent).content ?? [];

// What the editor adds around Plume's preset to keep what TipTap did.
describe("around the preset", () => {
  it("takes a rule back on Backspace although the trailing paragraph followed it", () => {
    const target = createEditor();
    type(target, "- ");
    expect(blocks(target)[0]?.type).toBe("bulletList");
    press(target, "Backspace");
    expect(blocks(target)[0]).toEqual(p(text("- ")));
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
});

// Where the preset differs from the TipTap code it replaced. Each asserts what TipTap did; when
// the preset learns it, the test passes and must become a plain one.
describe("differs from TipTap", () => {
  it.failing("Mod-b on a partly bold selection makes all of it bold", () => {
    const target = createEditor(doc(p(text("ab", ["bold"]), text("cd"))));
    target.commands.setTextSelection({ from: 1, to: 5 });
    press(target, "Mod-b");
    expect(blocks(target)[0]).toEqual(p(text("abcd", ["bold"])));
  });

  it.failing("Shift-Return in a code block leaves it", () => {
    const target = createEditor(doc({ type: "codeBlock", content: [text("x")] }));
    press(target, "Shift-Enter");
    expect(blocks(target)[0]).toEqual({
      type: "codeBlock",
      attrs: { language: null },
      content: [text("x")],
    });
    expect(target.state.selection.$from.parent.type.name).toBe("paragraph");
  });

  it.failing("Return keeps the marks the line ends with for the next line", () => {
    const target = createEditor(doc(p(text("ab", ["bold"]))));
    press(target, "Enter");
    type(target, "x");
    expect(blocks(target)[1]).toEqual(p(text("x", ["bold"])));
  });

  it.failing("taking a rule back also removes the paragraph appended after it", () => {
    const target = createEditor();
    type(target, "- ");
    press(target, "Backspace");
    expect(blocks(target)).toEqual([p(text("- "))]);
  });
});
