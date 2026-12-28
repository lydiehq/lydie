// The same clipboard pasted at the same place into the web editor and into a Plume session, as the phone
// has it, gives the same document: HTML of other apps, and content another editor copied that this
// schema does not allow.
import { expect, test } from "bun:test";

import { Session } from "@lydie/plume";
import { lydieClipboard, lydiePreset } from "@lydie/plume-lydie";
import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer, Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

import { createLydieExtensions } from "./extensions/index";
import { getLydieSchema } from "./schema";

const schema = getLydieSchema();
const text = (value: string): JSONContent => ({ type: "text", text: value });
const box = (type: string, ...content: JSONContent[]): JSONContent => ({ type, content });
const p = (value: string) => box("paragraph", text(value));
const heading: JSONContent = { ...box("heading", text("one")), attrs: { level: 2 } };

// A document of one block, and where the caret is.
const PLACES: Record<string, [JSONContent, number]> = {
  "the middle of a line": [p("one"), 2],
  "the start of a line": [p("one"), 1],
  "the end of a line": [p("one"), 4],
  "an empty line": [{ type: "paragraph" }, 1],
  "an item": [box("bulletList", box("listItem", p("one"))), 4],
  "a heading": [heading, 2],
  "a code block": [box("codeBlock", text("one")), 2],
  "a quote": [box("blockquote", p("one")), 3],
};

const HTML = [
  "<p>x</p>",
  "<p>x</p><p>y</p>",
  "<p>x</p>tail",
  "<b>x</b> y",
  "<div>x<div>y</div></div>",
  "<h2>x</h2>",
  "<h2>x</h2><p>y</p>",
  "<ul><li>x</li><li>y</li></ul>",
  "<ul><li><p>x</p></li></ul>",
  "<ul><li>x<ul><li>y</li></ul></li></ul>",
  "<li>x</li><li>y</li>",
  "<ul><p>x</p><p>y</p></ul>",
  "<hr>",
  "<p>x</p><hr><p>y</p>",
  "<pre><code>x\ny</code></pre>",
  "<blockquote><p>x</p></blockquote>",
  "<table><tr><td>x</td><td>y</td></tr></table>",
  '<img src="https://a.co/i.png">',
  "<b>x </b>",
  "<b>x</b> ",
  "<span>x</span><span> </span>",
  "<span> x</span>",
  "<b><span>x</span><i> y </i></b>",
  "<p>x </p>",
  "<p>x </p>\n",
  "<p>x </p><p> y </p>",
  "<p>x</p> y ",
  "<div>x </div>",
  "<ul><li>x </li></ul>",
  "<!--StartFragment--><b>x</b><!--EndFragment-->\n",
  "<!--StartFragment--><b>x </b><!--EndFragment-->\n",
  '<p>x <img src="https://a.co/i.png"> y </p>',
  '<p>x <img src="https://a.co/i.png"> <b> y</b> z</p>',
  '<img src="https://a.co/i.png"> y ',
  "<code>x </code>",
  "x&nbsp;",
];

const TEXT = [
  "**b** c",
  "a **b** c",
  "a**b**c",
  "**a**\n**b**",
  "***x***",
  "**a *b* c**",
  "*a* **b**",
  "_i_ snake_case_name 2*3*4",
  "~~s~~ ==h== `c`",
  "`**x**` **`y`**",
  "https://a.co. (www.b.co)",
  "https://a.co/x_y_z?q=a,b#c me@d.co mailto:me@d.co",
  "a.co file.md node.js readme.txt 1.2.3 192.168.0.1 localhost:3000",
  "javascript:alert(1)",
  "**https://a.co**",
  "[a](https://b.co)",
];

const CONTENT: Record<string, JSONContent> = {
  "a paragraph in a paragraph": box("paragraph", p("x")),
  "paragraphs in a list": box("bulletList", p("x"), p("y")),
  "an item in a quote": box("blockquote", box("listItem", p("x"))),
  "an item alone": box("listItem", p("x")),
  "a list without items": box("bulletList"),
  "a list in a list": box("bulletList", box("bulletList", box("listItem", p("x")))),
  "a divider in a paragraph": box("paragraph", { type: "horizontalRule" }),
  "an item that starts with a heading": box("bulletList", box("listItem", heading)),
  "text in a quote": box("blockquote", text("x")),
  "a cell alone": box("tableCell", p("x")),
  "a divider": { type: "horizontalRule" },
  "bold in code": box("codeBlock", { ...text("x"), marks: [{ type: "bold" }] }),
};

function onTheWeb(block: JSONContent, at: number, clip: { html?: string; text?: string }): unknown {
  const editor = new Editor({
    extensions: createLydieExtensions(),
    content: { type: "doc", content: [block] },
  });
  const { view } = editor;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
  if (clip.html) view.pasteHTML(clip.html);
  else view.pasteText(clip.text!);
  const json: unknown = view.state.doc.toJSON();
  editor.destroy();
  return json;
}

function onThePhone(
  block: JSONContent,
  at: number,
  clip: { html?: string; text?: string; fragment?: unknown },
) {
  const session = new Session({
    ...lydiePreset(schema, { fold: "editor", tables: "grid", mac: true }),
    ...lydieClipboard(schema),
    schema,
    doc: { type: "doc", content: [block] },
    mac: true,
  });
  const { state } = session;
  session.transact(state.tr.setSelection(TextSelection.create(state.doc, at)));
  session.dispatch({ type: "paste", rev: session.rev, ...clip });
  session.state.doc.check();
  return session.state.doc.toJSON() as unknown;
}

// What ProseMirror on the web puts on the clipboard for the block.
function copied(block: JSONContent): string {
  const holder = document.createElement("div");
  const content = Fragment.from(schema.nodeFromJSON(block));
  holder.append(DOMSerializer.fromSchema(schema).serializeFragment(content));
  holder.firstElementChild!.setAttribute("data-pm-slice", "0 0 []");
  return holder.innerHTML;
}

for (const [place, [block, at]] of Object.entries(PLACES)) {
  test(`HTML pasted into ${place}`, () => {
    for (const html of HTML)
      expect({ html, doc: onThePhone(block, at, { html }) }).toEqual({
        html,
        doc: onTheWeb(block, at, { html }),
      });
  });

  test(`plain text pasted into ${place}`, () => {
    for (const text of TEXT)
      expect({ text, doc: onThePhone(block, at, { text }) }).toEqual({
        text,
        doc: onTheWeb(block, at, { text }),
      });
  });

  test(`content the schema does not allow, pasted into ${place}`, () => {
    for (const [name, content] of Object.entries(CONTENT))
      expect({ name, doc: onThePhone(block, at, { fragment: [content] }) }).toEqual({
        name,
        doc: onTheWeb(block, at, { html: copied(content) }),
      });
  });
}
