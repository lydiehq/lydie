import { afterEach, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";

import { createLydieExtensions } from "./extensions";
import { recallUndo, rememberUndo } from "./undo-memory";

const open: Editor[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

const line = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
// Each has a schema of its own, as each tab's does.
function editorOn(...content: JSONContent[]) {
  const editor = new Editor({ extensions: createLydieExtensions() });
  const { state, schema } = editor;
  const doc = schema.nodeFromJSON({ type: "doc", content });
  editor.view.dispatch(
    state.tr.replaceWith(0, state.doc.content.size, doc.content).setMeta("addToHistory", false),
  );
  open.push(editor);
  return editor;
}
const lines = (editor: Editor) => editor.state.doc.children.map((block) => block.textContent);
const again = (editor: Editor) => editorOn(...editor.getJSON().content);

function edited() {
  const editor = editorOn(line("one"), line("two"), line("three"));
  editor.view.dispatch(editor.state.tr.insertText("!", 4));
  editor.commands.setTextSelection({ from: 7, to: 10 });
  editor.commands.toggleBold();
  editor.view.dispatch(editor.state.tr.delete(12, 17));
  expect(lines(editor)).toEqual(["one!", "two", ""]);
  return editor;
}

it("an editor opened again on the page undoes and redoes what the one before did", () => {
  const before = edited();
  rememberUndo("page", before.state);
  const editor = again(before);
  recallUndo("page", editor.view);
  expect(lines(editor)).toEqual(["one!", "two", ""]);
  editor.commands.undo();
  expect(lines(editor)).toEqual(["one!", "two", "three"]);
  expect(editor.getHTML()).toContain("<strong>two</strong>");
  editor.commands.undo();
  expect(editor.getHTML()).not.toContain("<strong>");
  expect([editor.state.selection.from, editor.state.selection.to]).toEqual([7, 10]);
  editor.commands.undo();
  expect(lines(editor)).toEqual(["one", "two", "three"]);
  expect(editor.commands.undo()).toBe(false);
  editor.commands.redo();
  expect(lines(editor)).toEqual(["one!", "two", "three"]);
});

it("what is typed afterwards is undone first", () => {
  const before = edited();
  rememberUndo("page", before.state);
  const editor = again(before);
  recallUndo("page", editor.view);
  editor.view.dispatch(editor.state.tr.insertText("new ", 1));
  editor.commands.undo();
  expect(lines(editor)).toEqual(["one!", "two", ""]);
  editor.commands.undo();
  expect(lines(editor)).toEqual(["one!", "two", "three"]);
});

it("nothing is undone on a page that was changed meanwhile, nor on another", () => {
  rememberUndo("page", edited().state);
  const editor = editorOn(line("one!"), line("two, from elsewhere"), line(""));
  recallUndo("other", editor.view);
  recallUndo("page", editor.view);
  expect(editor.commands.undo()).toBe(false);
  expect(lines(editor)).toEqual(["one!", "two, from elsewhere", ""]);
});

it("of changes too big to keep, the last ones that fit are", () => {
  const before = editorOn(line("one"), line("x".repeat(300_000)));
  before.view.dispatch(before.state.tr.insertText("!", 4));
  before.view.dispatch(before.state.tr.delete(6, before.state.doc.content.size));
  before.commands.insertContentAt(1, "a ");
  rememberUndo("page", before.state);
  const editor = again(before);
  recallUndo("page", editor.view);
  editor.commands.undo();
  expect(lines(editor)[0]).toBe("one!");
  expect(editor.commands.undo()).toBe(false);
});
