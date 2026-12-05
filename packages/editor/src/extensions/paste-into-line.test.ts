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

const text = (value: string): JSONContent => ({ type: "text", text: value });
const p = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [text(value)] } : { type: "paragraph" };
const h1 = (value: string): JSONContent => ({
  type: "heading",
  attrs: { level: 1 },
  content: [text(value)],
});
const toggle = (...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold: "closed" },
  content,
});
const bullet = (...content: JSONContent[]): JSONContent => ({
  type: "bulletList",
  content: [{ type: "listItem", content }],
});
const todo = (...content: JSONContent[]): JSONContent => ({
  type: "taskList",
  content: [{ type: "taskItem", attrs: { checked: false }, content }],
});
const quote = (...content: JSONContent[]): JSONContent => ({ type: "blockquote", content });

// What copying a heading's text puts on the clipboard (an open slice), copying the whole heading
// block (a closed one), and a heading copied from another site.
const HEADING_TEXT = '<h1 data-pm-slice="1 1 []">Big</h1>';
const HEADING_BLOCK = '<h1 data-pm-slice="0 0 []">Big</h1>';
const EXTERNAL = '<meta charset="utf-8"><h1>Big</h1>';

// Pastes `html` at the end of the first textblock, and returns the blocks before the last
// paragraph ("after", which keeps the pasted-into block from being the document's last).
function paste(block: JSONContent, html: string): JSONContent[] {
  editor = new Editor({
    extensions: createLydieExtensions(),
    content: { type: "doc", content: [block, p("after")] },
  });
  let caret = -1;
  editor.state.doc.descendants((node, pos) => {
    if (caret === -1 && node.isTextblock) caret = pos + 1 + node.content.size;
  });
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, caret)));
  editor.view.pasteHTML(html);
  return ((editor.getJSON() as JSONContent).content ?? []).slice(0, -1);
}

describe("pasting a heading into a block's line", () => {
  it.each([
    ["heading text", HEADING_TEXT],
    ["a heading block", HEADING_BLOCK],
    ["an external heading", EXTERNAL],
  ])("keeps an empty toggle a toggle list (%s)", (_name, html) => {
    expect(paste(toggle(p()), html)).toEqual([toggle(p("Big"))]);
  });

  it("adds the text to a toggle line that has some", () => {
    expect(paste(toggle(p("abc")), HEADING_BLOCK)).toEqual([toggle(p("abcBig"))]);
  });

  it.each([
    ["bulleted item", bullet],
    ["to-do", todo],
    ["quote", quote],
  ])("keeps an empty %s what it is", (_name, wrap) => {
    expect(paste(wrap(p()), HEADING_TEXT)).toEqual([wrap(p("Big"))]);
  });

  it("still turns an empty paragraph into the heading, as Notion does", () => {
    expect(paste(p(), HEADING_TEXT)).toEqual([h1("Big")]);
  });
});
