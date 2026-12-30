import { afterEach, beforeEach, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";

import { createLydieExtensions } from "./index";

// The browser has moved the caret and not said so yet.
const quiet = (event: Event) => event.stopImmediatePropagation();
let editor: Editor;

beforeEach(() => {
  document.addEventListener("selectionchange", quiet, true);
  editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    extensions: createLydieExtensions(),
    content: "<p>First</p><p>three selected words</p><p>Last</p>",
  });
  editor.view.focus();
  editor.commands.setTextSelection({ from: 8, to: 28 });
});

afterEach(() => {
  document.removeEventListener("selectionchange", quiet, true);
  editor.destroy();
  document.body.replaceChildren();
});

const press = (key: string, keyCode: number) =>
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }),
  );
const lines = () => editor.state.doc.children.map((line) => line.textContent);

it.each([
  ["Tab", 9, ["First", "three selected words\t", "Last"]],
  ["Enter", 13, ["First", "three selected words", "", "Last"]],
  ["Backspace", 8, ["First", "three selected words", "Last"]],
])("%s right after an arrow key does not replace what was selected", (key, code, wanted) => {
  const text = editor.view.dom.querySelectorAll("p")[1]!.firstChild!;
  getSelection()!.collapse(text, text.textContent!.length);
  expect(editor.state.selection.empty).toBe(false);
  press(key, code);
  expect(lines()).toEqual(wanted);
});

it("a key still acts on what is selected", () => {
  press("Enter", 13);
  expect(lines()).toEqual(["First", "", "", "Last"]);
});
