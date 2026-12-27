import { expect, test } from "bun:test";

import { lydieClipboard } from "@lydie/plume-lydie";
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";

import { LYDIE_MARK_NAMES, LYDIE_NODE_NAMES } from "./extensions/index";
import { parseHtml } from "./html";
import { getLydieSchema } from "./schema";

const text = (value: string, ...marks: JSONContent[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks: marks as never } : {}),
});
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const box = (type: string, attrs: object | null, ...content: JSONContent[]): JSONContent => ({
  type,
  ...(attrs ? { attrs } : {}),
  content,
});
const link = { target: "Page", heading: "Part", blockId: null, alias: "it" };
const cell = { colspan: 1, rowspan: 1, colwidth: [120], align: "right" };

const BLOCKS: JSONContent[] = [
  p(
    text("b", { type: "bold" }),
    text("i", { type: "italic" }),
    text("s", { type: "strike" }),
    text("c", { type: "code" }),
    text("h", { type: "highlight" }),
    text("l", { type: "link", attrs: { href: "https://a.co/?a=1&b=2", title: null } }),
    { type: "hardBreak" },
    text("x < y "),
    { type: "wikiLink", attrs: link },
    { type: "wikiLink", attrs: { ...link, heading: null, blockId: "b1", alias: null } },
    box("mathInline", null, text("a < b")),
    { type: "footnoteReference", attrs: { label: "1" } },
    { type: "rawInline", attrs: { source: "<kbd>K</kbd>" } },
  ),
  box("heading", { level: 3 }, text("Title")),
  box(
    "bulletList",
    null,
    box(
      "listItem",
      null,
      p(text("a")),
      box("bulletList", null, box("listItem", null, p(text("b")))),
    ),
  ),
  box("orderedList", { start: 4 }, box("listItem", null, p(text("a")))),
  box(
    "taskList",
    null,
    box("taskItem", { checked: true }, p(text("a"))),
    box("taskItem", { checked: false }, p(text("b"))),
  ),
  box("blockquote", null, p(text("a")), p(text("b"))),
  box("codeBlock", { language: "ts" }, text("let a = 1\n\n  b()")),
  { type: "horizontalRule" },
  { type: "image", attrs: { src: "https://a.co/i.png", alt: "A cat|right|300", title: "T" } },
  box(
    "table",
    null,
    box(
      "tableRow",
      null,
      box("tableHeader", cell, p(text("a"))),
      box("tableHeader", { ...cell, align: null }, p(text("b"))),
    ),
    box(
      "tableRow",
      null,
      box("tableCell", { ...cell, colspan: 2, colwidth: [120, 80] }, p(text("c"))),
    ),
  ),
  box("callout", { kind: "warning", title: "Mind", fold: null }, p(text("a"))),
  box("callout", { kind: "note", title: null, fold: "open" }, p(text("a"))),
  box(
    "callout",
    { kind: "toggle", title: null, fold: "closed" },
    p(text("line")),
    p(text("under")),
  ),
  { type: "embed", attrs: { ...link, target: "pic.png", heading: null, alias: "right|300" } },
  box("mathBlock", null, text("a < b\n  c")),
  box("footnoteDefinition", { label: "1" }, p(text("note"))),
  box("directive", { name: "aside", attrs: { a: 'say "x"' } }, p(text("a"))),
  box(
    "columnList",
    null,
    box("column", { width: 40 }, p(text("a"))),
    box("column", { width: null }, p(text("b"))),
  ),
  { type: "rawBlock", attrs: { source: "<details>\n  x\n</details>" } },
];

const schema = getLydieSchema();
const clipboard = lydieClipboard(schema);
const doc = schema.nodeFromJSON({ type: "doc", content: BLOCKS });

const nodesOf = (html: string) =>
  new globalThis.DOMParser().parseFromString(html, "text/html").body;

test("the blocks here hold every node and mark of the schema", () => {
  const held = new Set<string>(["doc"]);
  doc.descendants((node) => {
    held.add(node.type.name);
    for (const mark of node.marks) held.add(mark.type.name);
  });
  expect([...held].sort()).toEqual([...LYDIE_NODE_NAMES, ...LYDIE_MARK_NAMES].sort());
});

for (const [index, content] of BLOCKS.entries()) {
  const node = doc.child(index);
  const json = { type: "doc", content: [node.toJSON() as JSONContent] };
  test(`${content.type} ${index}: what the phone copies is the same block on the web, and back`, () => {
    expect(parseHtml(nodesOf(clipboard.toHTML(new Slice(Fragment.from(node), 0, 0))))).toEqual(
      json,
    );
    const holder = document.createElement("div");
    holder.append(DOMSerializer.fromSchema(schema).serializeNode(node));
    const read = lydieClipboard(schema).parseHTML(holder.innerHTML)!;
    expect({ type: "doc", content: read.content.toJSON() as JSONContent[] }).toEqual(json);
  });
}
