import { describe, expect, test } from "bun:test";

import { parse, schema } from "@lydie/markdown";
import type { Node as PMNode, Slice } from "prosemirror-model";

import { expectInStep, open, preset } from "../../test/open";
import { standardSchema } from "../index";
import { htmlClipboard, readHTML, writeHTML } from "./index";

// One line per block, indented by depth; marks wrap their text as <mark>…</mark>.
function outline(slice: Slice): string[] {
  const lines: string[] = [];
  const inline = (node: PMNode) => {
    let text = node.isText ? node.text! : `{${node.type.name}}`;
    for (const mark of node.marks) text = `<${mark.type.name}>${text}</${mark.type.name}>`;
    return text;
  };
  const walk = (node: PMNode, depth: number) => {
    const attrs = Object.entries(node.attrs)
      .filter(([key, value]) => value !== null && !["colspan", "rowspan", "title"].includes(key))
      .map(([key, value]) => `${key}=${String(value)}`);
    const head = attrs.length ? `${node.type.name}(${attrs.join(",")})` : node.type.name;
    if (node.isTextblock) {
      const content: string[] = [];
      node.forEach((child) => content.push(inline(child)));
      lines.push(`${"  ".repeat(depth)}${head}${content.length ? ` ${content.join("")}` : ""}`);
      return;
    }
    lines.push(`${"  ".repeat(depth)}${head}`);
    node.forEach((child) => walk(child, depth + 1));
  };
  slice.content.forEach((node) => walk(node, 0));
  return lines;
}

describe("HTML other apps put on the pasteboard", () => {
  test("Apple Notes on macOS (Cocoa's HTML writer): p.p1 lines, an empty line as <br>", () => {
    const html = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
<style type="text/css">
p.p1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 13.0px 'Helvetica Neue'}
li.li1 {margin: 0.0px 0.0px 0.0px 0.0px; font: 13.0px 'Helvetica Neue'}
</style>
</head>
<body>
<p class="p1"><b>Groceries</b></p>
<p class="p1"><br></p>
<ul class="ul1">
<li class="li1">Milk</li>
<li class="li1">Eggs<span class="Apple-converted-space">&nbsp;</span>
<ul class="ul1">
<li class="li1">brown</li>
</ul>
</li>
</ul>
<p class="p1">Call <i>Anna</i> later</p>
</body>
</html>`;
    expect(outline(readHTML(html, schema))).toEqual([
      "paragraph <bold>Groceries</bold>",
      "bulletList",
      "  listItem",
      "    paragraph Milk",
      "  listItem",
      "    paragraph Eggs ",
      "    bulletList",
      "      listItem",
      "        paragraph brown",
      "paragraph Call <italic>Anna</italic> later",
    ]);
  });

  test("Google Docs: everything in a <b> that is not bold, formats in each span's style", () => {
    const span = (style: string, text: string) =>
      `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-variant:normal;vertical-align:baseline;white-space:pre;white-space:pre-wrap;${style}">${text}</span>`;
    const html = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-4f2c1a7e-7fff-1b2c-3d4e-5f6a7b8c9d0e"><h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;">${span("font-weight:400;font-style:normal;text-decoration:none;", "Plan")}</h1><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${span("font-weight:700;font-style:normal;text-decoration:none;", "Bold")}${span("font-weight:400;font-style:normal;text-decoration:none;", ", ")}${span("font-weight:400;font-style:italic;text-decoration:none;", "italic")}${span("font-weight:400;font-style:normal;text-decoration:line-through;", ", gone")}</p><br><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">${span("font-weight:400;", "One")}</p></li><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:circle;font-size:11pt;" aria-level="2"><p dir="ltr" role="presentation">${span("font-weight:400;", "Nested")}</p></li></ul></ul><p dir="ltr"><a href="https://example.com/" style="text-decoration:none;">${span("font-weight:400;color:#1155cc;text-decoration:underline;", "link")}</a></p></b><br class="Apple-interchange-newline">`;
    expect(outline(readHTML(html, schema))).toEqual([
      "heading(level=1) Plan",
      "paragraph <bold>Bold</bold>, <italic>italic</italic><strike>, gone</strike>",
      "bulletList",
      "  listItem",
      "    paragraph One",
      "    bulletList",
      "      listItem",
      "        paragraph Nested",
      "paragraph <link>link</link>",
    ]);
  });

  test("Notion (its HTML export's shapes): to-dos with checkbox divs, a quote, a numbered list", () => {
    const html = `<meta charset="utf-8"><h2 id="a1" class="">Tasks</h2><ul id="b2" class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">Write spec</span></li></ul><ul id="c3" class="to-do-list"><li><div class="checkbox checkbox-off"></div> <span class="to-do-children-unchecked">Ship it</span></li></ul><blockquote id="d4" class="">Quoted <code>code</code></blockquote><ol type="1" id="e5" class="numbered-list" start="3"><li>Third</li></ol>`;
    expect(outline(readHTML(html, schema))).toEqual([
      "heading(level=2) Tasks",
      "taskList",
      "  taskItem(checked=true)",
      "    paragraph Write spec",
      "taskList",
      "  taskItem(checked=false)",
      "    paragraph Ship it",
      "blockquote",
      "  paragraph Quoted <code>code</code>",
      "orderedList(start=3)",
      "  listItem",
      "    paragraph Third",
    ]);
  });

  const GITHUB = `<div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">Install</h2><a id="user-content-install" class="anchor" aria-label="Permalink: Install" href="#install"><svg class="octicon octicon-link" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m7.775 3.275"></path></svg></a></div>
<ul class="contains-task-list">
<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox" checked=""> Clone</li>
<li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox"> Build</li>
</ul>
<div class="highlight highlight-source-shell notranslate position-relative overflow-auto" dir="auto"><pre>bun install
bun <span class="pl-c1">test</span></pre></div>
<markdown-accessiblity-table><table>
<thead>
<tr>
<th>Name</th>
<th align="center">Size</th>
</tr>
</thead>
<tbody>
<tr>
<td><a href="https://github.com/a/b">b</a></td>
<td align="center">2</td>
</tr>
</tbody>
</table></markdown-accessiblity-table>
<p dir="auto">Run <code>bun dev</code>, see <a href="https://example.com" rel="nofollow">docs</a>.</p>`;

  test("GitHub's rendered Markdown: task list, highlighted code, a table with alignment", () => {
    expect(outline(readHTML(GITHUB, schema))).toEqual([
      "heading(level=2) Install",
      "taskList",
      "  taskItem(checked=true)",
      "    paragraph Clone",
      "  taskItem(checked=false)",
      "    paragraph Build",
      "codeBlock(language=shell) bun install\nbun test",
      "table",
      "  tableRow",
      "    tableHeader",
      "      paragraph Name",
      "    tableHeader(align=center)",
      "      paragraph Size",
      "  tableRow",
      "    tableCell",
      "      paragraph <link>b</link>",
      "    tableCell(align=center)",
      "      paragraph 2",
      "paragraph Run <code>bun dev</code>, see <link>docs</link>.",
    ]);
  });

  test("what a schema lacks is left out: no tables or task lists, their text stays", () => {
    expect(outline(readHTML(GITHUB, standardSchema))).toEqual([
      "heading(level=2) Install",
      "taskList",
      "  taskItem(checked=true)",
      "    paragraph Clone",
      "  taskItem(checked=false)",
      "    paragraph Build",
      "codeBlock(language=shell) bun install\nbun test",
      "paragraph Name",
      "paragraph Size",
      "paragraph <link>b</link>",
      "paragraph 2",
      "paragraph Run <code>bun dev</code>, see <link>docs</link>.",
    ]);
  });

  test("Chrome, part of a line: styled spans go into the line the caret is in", () => {
    const html = `<meta charset='utf-8'><!--StartFragment--><span style="color: rgb(32, 33, 36); font-family: arial, sans-serif; font-size: 14px; font-style: normal; font-weight: 400;">A sentence with </span><b style="color: rgb(32, 33, 36); font-family: arial, sans-serif;">bold</b><span style="color: rgb(32, 33, 36); font-weight: 400;"> words &amp; <a href="javascript:alert(1)">no script</a></span><!--EndFragment-->`;
    const { session, view } = open("Before after\n", { ...preset, ...htmlClipboard(schema) });
    const first = view.blocks[0]!.key;
    view.send({
      type: "select",
      anchor: { block: first, offset: 7 },
      head: { block: first, offset: 7 },
    });
    view.send({ type: "paste", text: "A sentence with bold words & no script", html });
    expect(session.state.doc.firstChild!.toJSON()).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "Before A sentence with " },
        { type: "text", text: "bold", marks: [{ type: "bold" }] },
        { type: "text", text: " words & no scriptafter" },
      ],
    });
    expectInStep(session, view);
  });
});

test("what the writer writes the reader reads back as the same document", () => {
  const doc = parse(`# Title

Some **bold**, *italic*, ~~gone~~, \`code\`, ==marked== and [a link](https://a.co).\\
Next line

- one
  - nested
- two

3. three

- [x] done
- [ ] todo

> quoted

\`\`\`ts
let a = 1;
\`\`\`

---

| A | B |
| :-- | --: |
| c | d |

![alt](https://a.co/i.png)
`).doc;
  const html = writeHTML(doc.content);
  expect(readHTML(html, schema).content.toJSON()).toEqual(doc.content.toJSON());
});

test("copy gives HTML other apps read, with the hook", () => {
  const { session, view } = open("**Hi** there\n", { ...preset, ...htmlClipboard(schema) });
  const first = view.blocks[0]!.key;
  const copied = session.copy({
    anchor: { block: first, offset: 0 },
    head: { block: first, offset: 8 },
  });
  expect(copied?.html).toBe("<p><strong>Hi</strong> there</p>");
});

test("a space at the end of what was copied stays: the text goes on into the line it lands in", () => {
  const slice = readHTML('<span style="font-weight:400;">and plain </span>', schema);
  expect(slice.content.textBetween(0, slice.content.size)).toBe("and plain ");
  const block = readHTML("<p>whole line </p><p>next </p>", schema);
  expect(block.content.firstChild!.textContent).toBe("whole line");
});
