// Addresses typed become links as TipTap's autolink makes them, by the preset's rule: the web editor
// and the phone against TipTap's Link alone.
import { expect, test } from "bun:test";

import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { Editor } from "@tiptap/core";
import type { AnyExtension } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { Link } from "@tiptap/extension-link";
import type { Node as PMNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";

import { createLydieExtensions } from "./extensions/index";
import { getLydieSchema } from "./schema";

const WORDS = [
  "a.co",
  "A.CO",
  "www.a.co",
  "https://a.co",
  "http://a.co/x_y?q=1&r=a,b#c",
  "ftp://a.co",
  "mailto:me@a.co",
  "me@a.co",
  "me+x.y@a-b.co.uk",
  "(a.co)",
  "[a.co]",
  "((a.co))",
  "(a.co]",
  "{a.co}",
  '"a.co"',
  "a.co.",
  "a.co,",
  "https://a.co.",
  "https://a.co!",
  "a.co)",
  "a.co/b)",
  "https://a.co/a_(b)",
  "(https://a.co/a_(b))",
  "a.co,b.co",
  "a.co/b.co",
  "a.co1",
  "a.co-b",
  "x:a.co",
  "node.js",
  "readme.txt",
  "file.md",
  "it.is",
  "e.g.",
  "1.2.3",
  "192.168.0.1",
  "http://192.168.0.1/x",
  "localhost",
  "localhost:3000",
  "http://localhost:3000",
  "me@localhost",
  "user:pw@a.co",
  "javascript:alert(1)",
  "https://",
  "a..co",
  "@a.co",
  "#a.co",
  "**a.co",
  "münchen.de",
  "a.co:80/x",
  "see",
];

const schema = getLydieSchema();
const links = (doc: PMNode) => {
  const found: [string, unknown][] = [];
  doc.descendants((node) => {
    const link = node.marks.find((mark) => mark.type.name === "link");
    if (link) found.push([node.text!, link.attrs.href]);
  });
  return found;
};

function typedIn(extensions: AnyExtension[], text: string) {
  const editor = new Editor({ extensions, content: "<p></p>" });
  const { view } = editor;
  for (const char of text) {
    const { from, to } = view.state.selection;
    const deflt = () => view.state.tr.insertText(char, from, to);
    if (char === "\n") {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      view.dom.dispatchEvent(event);
    } else if (!view.someProp("handleTextInput", (f) => f(view, from, to, char, deflt)))
      view.dispatch(deflt());
  }
  const found = links(view.state.doc);
  editor.destroy();
  return found;
}

function typedOnThePhone(text: string) {
  const session = new Session({
    ...lydiePreset(schema, { fold: "editor", tables: "grid", mac: true }),
    schema,
    mac: true,
  });
  for (const char of text) {
    const at = session.snapshot().selection!.head;
    if (char === "\n") session.dispatch({ type: "split", rev: session.rev });
    else
      session.dispatch({
        type: "edit",
        from: at,
        to: at,
        text: char,
        applied: false,
        rev: session.rev,
      });
  }
  return links(session.state.doc);
}

const tiptap = () => [
  StarterKit.configure({ link: false, code: false }),
  Code,
  Link.configure({ defaultProtocol: "https" }),
];

for (const [end, name] of [
  [" ", "a space"],
  ["\n", "Return"],
]) {
  test(`every kind of address, and what is none, ended by ${name}`, () => {
    for (const word of WORDS) {
      const text = `x ${word}${end}`;
      const wanted = { text, links: typedIn(tiptap(), text) };
      expect({ text, links: typedIn(createLydieExtensions(), text) }).toEqual(wanted);
      expect({ text, links: typedOnThePhone(text) }).toEqual(wanted);
    }
    expect(typedIn(tiptap(), `x a.co${end}`)).toEqual([["a.co", "https://a.co"]]);
  });
}
