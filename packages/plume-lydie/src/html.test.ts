import { describe, expect, test } from "bun:test";

import { parse, schema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { readHTML, writeHTML } from "@lydie/plume/html";
import type { Node as PMNode, Slice } from "prosemirror-model";

import { lydieClipboard } from "./index";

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

describe("tables", () => {
  const html = `<google-sheets-html-origin><table cellspacing="0"><colgroup><col width="100"/></colgroup><tbody><tr><td style="font-weight:bold;">A</td><td><p>one</p><p>two</p></td></tr><tr><td colspan="2" style="text-align:center">wide</td></tr><tr><td></td><td><ul><li>x</li><li>y</li></ul></td></tr></tbody></table></google-sheets-html-origin>`;

  test("a hosted page's cell holds the blocks", () => {
    const read = outline(readHTML(html, hostedSchema));
    expect(read.slice(4, 7)).toEqual([
      "    tableCell",
      "      paragraph one",
      "      paragraph two",
    ]);
    expect(read.slice(-6)).toEqual([
      "    tableCell",
      "      bulletList",
      "        listItem",
      "          paragraph x",
      "        listItem",
      "          paragraph y",
    ]);
  });
});

const OWN = `> [!tip]- Tip title
> hidden

> [!toggle]+
> line
>
> inside

See [[Note#Part|the note]], $x^2$[^1] and <kbd>k</kbd>

![[Plans#^b1]]

$$
a < b
$$

[^1]: The *note*

:::aside{a="b"}
Inside
:::

::::columns
:::column{width="40%"}
One
:::

:::column
Two
:::
::::

<div>raw</div>
`;

test("Lydie's own blocks and links survive the clipboard, in both schemas' forms", () => {
  const { doc } = parse(OWN);
  const types = new Set<string>();
  doc.descendants((node) => void types.add(node.type.name));
  for (const name of ["callout", "wikiLink", "embed", "mathInline", "mathBlock", "directive"])
    expect(types).toContain(name);
  for (const name of ["footnoteReference", "footnoteDefinition", "column", "rawBlock", "rawInline"])
    expect(types).toContain(name);
  const html = writeHTML(doc.content);
  expect(readHTML(html, schema).content.toJSON()).toEqual(doc.content.toJSON());
  const folds: unknown[] = [];
  lydieClipboard(hostedSchema)
    .parseHTML(html)!
    .content.descendants((node) => {
      if (node.type.name === "callout") folds.push(node.attrs.fold);
    });
  expect(folds).toEqual(["closed", "open"]);
});

// What the web editor's own serializer (@lydie/editor) puts on the clipboard.
test("the web editor's clipboard is read as what it was", () => {
  const html = `<div data-kind="tip" data-title="T" data-fold="closed" data-type="callout" data-folded="true"><div data-callout-title="" contenteditable="false">T</div><div data-callout-content=""><p>in</p></div></div><p><code><mark>a</mark></code><a data-target="Note" data-heading="H" data-alias="al" data-type="wiki-link">al</a><sup data-label="1" data-type="footnote-reference"></sup><span data-type="math-inline">a^2</span><span data-type="raw-inline">&lt;br&gt;</span></p><div data-target="Note" data-block-id="b" data-type="embed"><span>![[Note#^b]]</span></div><ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>t</p></div></li></ul><table style="width: 120px;"><colgroup><col style="width: 120px;"></colgroup><tbody><tr><th colwidth="120" style="text-align: right;"><p>h</p></th></tr></tbody></table>`;
  expect(outline(readHTML(html, schema))).toEqual([
    "callout(kind=tip,fold=-)",
    "  paragraph in",
    "paragraph <code><highlight>a</highlight></code>{wikiLink}{footnoteReference}{mathInline}{rawInline}",
    "embed(target=Note,blockId=b)",
    "taskList",
    "  taskItem(checked=true)",
    "    paragraph t",
    "table",
    "  tableRow",
    "    tableHeader(colwidth=120,align=right)",
    "      paragraph h",
  ]);
});
