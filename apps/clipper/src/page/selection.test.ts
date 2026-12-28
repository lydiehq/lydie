import { afterEach, describe, expect, it } from "bun:test";

import { selectionHtml } from "./selection.ts";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  document.head.replaceChildren();
});

function select(...ranges: [Node, number, Node, number][]): void {
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  for (const [startNode, start, endNode, end] of ranges) {
    const range = document.createRange();
    range.setStart(startNode, start);
    range.setEnd(endNode, end);
    selection.addRange(range);
  }
}

function text(selector: string): Text {
  return document.querySelector(selector)!.firstChild as Text;
}

describe("selectionHtml", () => {
  it("is empty without a selection", () => {
    document.body.innerHTML = "<p>Hello</p>";
    expect(selectionHtml(document)).toBe("");
  });

  it("makes words inside one paragraph a paragraph", () => {
    document.body.innerHTML = "<p>The quick brown fox</p>";
    select([text("p"), 4, text("p"), 15]);
    expect(selectionHtml(document)).toBe("<p>quick brown</p>");
  });

  it("keeps a selection inside a code block as code, with its language", () => {
    document.body.innerHTML =
      '<div class="highlight highlight-source-python"><pre>def f():\n    return 1\n</pre></div>';
    select([text("pre"), 0, text("pre"), 21]);
    expect(selectionHtml(document)).toBe(
      '<pre><code class="language-python">def f():\n    return 1</code></pre>',
    );
  });

  it("keeps a code block's <br> lines, and the page's own markup", () => {
    document.body.innerHTML = "<pre>a<br>b</pre>";
    const pre = document.querySelector("pre")!;
    select([pre, 0, pre, 3]);
    expect(selectionHtml(document)).toBe("<pre><code>a\nb</code></pre>");
    expect(document.body.innerHTML).toBe("<pre>a<br>b</pre>");
  });

  it("puts list items back in their list", () => {
    document.body.innerHTML = "<ol><li>One</li><li>Two</li><li>Three</li></ol>";
    select([text("li:nth-child(1)"), 1, text("li:nth-child(2)"), 3]);
    expect(selectionHtml(document)).toBe("<ol><li>ne</li><li>Two</li></ol>");
  });

  it("keeps whole paragraphs and resolves their links and images", () => {
    document.head.innerHTML = '<base href="https://example.com/blog/post">';
    document.body.innerHTML =
      '<p id="a">See <a href="/docs?utm_source=x">the docs</a> now</p><p id="b">A <img src="/a.png" srcset="/a@2x.png 2x"> picture</p>';
    const a = document.getElementById("a")!;
    const b = document.getElementById("b")!;
    select([a, 0, b, b.childNodes.length]);
    const html = selectionHtml(document);
    expect(html).toBe(
      '<p id="a">See <a href="https://example.com/docs">the docs</a> now</p><p id="b">A <img src="https://example.com/a@2x.png"> picture</p>',
    );
  });
});
