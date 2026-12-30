import { describe, expect, test } from "bun:test";

import { renderMarkdown, safeUrl } from "./html";

describe("share page HTML", () => {
  test("renders the Lydie dialect", () => {
    const html = renderMarkdown(
      "# Title\n\nSome **bold** and [a link](https://lydie.co).\n\n- [x] done\n\n> [!tip] Hint\n> body\n\n```ts\nlet a = 1 < 2;\n```\n\nSee [[Other note|the other]].\n",
      { resolveLink: (target) => (target === "Other note" ? "/s/tok/01ABC" : null) },
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain(
      '<a href="https://lydie.co" rel="noopener noreferrer nofollow">a link</a>',
    );
    expect(html).toContain('<input type="checkbox" disabled checked>');
    expect(html).toContain('<div class="callout" data-type="callout" data-kind="tip">');
    expect(html).toMatch(
      /<div class="callout-title" data-callout-title><svg [^>]*>.*?<\/svg>Hint<\/div><div class="callout-body" data-callout-content><p>body<\/p><\/div>/,
    );
    expect(html).toContain('<code class="language-ts">let a = 1 &lt; 2;</code>');
    expect(html).toContain('<a class="wikilink" href="/s/tok/01ABC">the other</a>');
  });

  test("a toggle is a <details> whose summary is its first block", () => {
    expect(renderMarkdown("> [!toggle]-\n> ## Plans\n>\n> hidden\n")).toBe(
      '<details class="toggle" data-type="toggle"><summary><h2>Plans</h2></summary><div class="toggle-body"><p>hidden</p></div></details>',
    );
    expect(renderMarkdown("> [!toggle]+\n> A **line**\n")).toBe(
      '<details class="toggle" data-type="toggle" open><summary>A <strong>line</strong></summary><div class="toggle-body"></div></details>',
    );
  });

  test("an image keeps the width and alignment it was given, and neither is its alt text", () => {
    const html = renderMarkdown(
      "![A cat|center|240](cat.png)\n\n![[pic.png|right|300]]\n\n![[wide.png]]\n",
      { resolveAsset: (src) => `/files/${src}` },
    );
    expect(html).toContain(
      '<img src="/files/cat.png" alt="A cat" width="240" data-align="center" loading="lazy">',
    );
    expect(html).toContain(
      '<img src="/files/pic.png" alt="pic" width="300" data-align="right" loading="lazy">',
    );
    expect(html).toContain('<img src="/files/wide.png" alt="wide" loading="lazy">');
  });

  test("imageSrc changes where images load from, not where links go", () => {
    const html = renderMarkdown(
      "![a](https://x.test/a.png) [b](https://x.test/b.png)\n\n![[c.png]]\n",
      {
        resolveAsset: (src) => (src === "c.png" ? "https://x.test/c.png" : undefined),
        imageSrc: (url) => `/proxy?u=${url}`,
      },
    );
    expect(html).toContain('<img src="/proxy?u=https://x.test/a.png" alt="a" loading="lazy">');
    expect(html).toContain('<a href="https://x.test/b.png"');
    expect(html).toContain('<img src="/proxy?u=https://x.test/c.png" alt="c" loading="lazy">');
  });

  test("wraps a table as the editor does", () => {
    expect(renderMarkdown("| A |\n| --- |\n| 1 |\n")).toBe(
      '<div class="tableWrapper"><table><tr><th>A</th></tr><tr><td>1</td></tr></table></div>',
    );
  });

  test("draws a table's column widths as the editor does", () => {
    expect(renderMarkdown(':::table{widths="120 auto"}\n| A | B |\n| --- | --- |\n:::\n')).toBe(
      '<div class="tableWrapper"><table style="min-width: 168px"><colgroup><col style="width: 120px"><col></colgroup><tr><th>A</th><th>B</th></tr></table></div>',
    );
  });

  test("never emits markup from the body", () => {
    const html = renderMarkdown(
      "<script>alert(1)</script>\n\nText <img src=x onerror=alert(1)> and [x](javascript:alert(1)) and ![i](javascript:alert(2)) and [y](java\tscript:z).\n\n[[<b>t</b>]]\n",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("lays columns out as the editor does, with their widths", () => {
    const html = renderMarkdown(
      '::::columns\n:::column{width="40%"}\nLeft **side**\n\nMore\n:::\n:::column\nRight\n:::\n:::column\n- item\n:::\n::::\n',
    );
    expect(html).toBe(
      '<div class="columns" data-type="column-list">' +
        '<div class="column" data-type="column" data-width="40" style="flex-grow: 40"><p>Left <strong>side</strong></p><p>More</p></div>' +
        '<div class="column" data-type="column" style="flex-grow: 30"><p>Right</p></div>' +
        '<div class="column" data-type="column" style="flex-grow: 30"><ul><li><p>item</p></li></ul></div>' +
        "</div>",
    );
  });

  test("wraps and separates the blocks inside columns too", () => {
    const html = renderMarkdown("::::columns\n:::column\nA\n\nB\n:::\n:::column\nC\n:::\n::::\n", {
      blockSeparator: "\n",
      wrapBlock: (node, inner) => `[${node.type.name}]${inner}`,
    });
    expect(html).toBe(
      '[columnList]<div class="columns" data-type="column-list">' +
        '[column]<div class="column" data-type="column" style="flex-grow: 50">[paragraph]<p>A</p>\n[paragraph]<p>B</p></div>\n' +
        '[column]<div class="column" data-type="column" style="flex-grow: 50">[paragraph]<p>C</p></div>' +
        "</div>",
    );
  });

  test("an override replaces only the nodes it answers for, wherever they are", () => {
    const html = renderMarkdown("Before $x^2$ after.\n\n- item with $y$\n\n![[Tasks.base]]\n", {
      override: (node) =>
        node.type.name === "mathInline"
          ? `<math>${node.textContent}</math>`
          : node.type.name === "embed"
            ? "<table></table>"
            : undefined,
    });
    expect(html).toBe(
      "<p>Before <math>x^2</math> after.</p><ul><li><p>item with <math>y</math></p></li></ul><table></table>",
    );
  });

  test("inline code the caller answers for is shown as its text, without the code", () => {
    const html = renderMarkdown("Total **`= this.total`**, not `x < y`.\n", {
      inlineCode: (text) => (text === "= this.total" ? "€1,200 <net>" : undefined),
    });
    expect(html).toBe(
      "<p>Total <strong>€1,200 &lt;net&gt;</strong>, not <code>x &lt; y</code>.</p>",
    );
  });

  test("allows only safe URLs", () => {
    expect(safeUrl("https://a.b/c")).toBe("https://a.b/c");
    expect(safeUrl("notes/page.md")).toBe("notes/page.md");
    expect(safeUrl("#heading")).toBe("#heading");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(safeUrl("data:image/png;base64,iVBORw0KGgo=", true)).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(safeUrl("vbscript:x")).toBeNull();
  });
});
