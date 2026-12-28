import { describe, expect, it } from "bun:test";

import { languageOf, markCodeLanguages, normaliseCodeBlocks } from "./code.ts";

function box(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

function languages(html: string): (string | null)[] {
  const root = box(html);
  markCodeLanguages(root);
  return [...root.querySelectorAll("pre")].map((pre) => pre.getAttribute("data-lang"));
}

describe("code languages", () => {
  it("reads GitHub's TextMate scopes and labels the wrapper too", () => {
    const root = box(
      '<div class="highlight highlight-source-js notranslate"><pre>const a = 1;</pre><div class="zeroclipboard-container"></div></div>',
    );
    markCodeLanguages(root);
    expect(root.querySelector("pre")?.getAttribute("data-lang")).toBe("js");
    expect(root.querySelector(".highlight")?.getAttribute("data-lang")).toBe("js");
    expect(
      languages('<div class="highlight highlight-text-html-basic"><pre>x</pre></div>'),
    ).toEqual(["html"]);
    expect(languages('<div class="highlight highlight-source-shell"><pre>x</pre></div>')).toEqual([
      "shell",
    ]);
    expect(languages('<div class="highlight highlight-source-python"><pre>x</pre></div>')).toEqual([
      "python",
    ]);
  });

  it("reads Prism, highlight.js, Shiki, Rouge, Pygments and SyntaxHighlighter", () => {
    expect(languages('<pre class="language-ts"><code class="language-ts">x</code></pre>')).toEqual([
      "ts",
    ]);
    expect(languages('<pre><code class="hljs language-python">x</code></pre>')).toEqual(["python"]);
    expect(
      languages('<pre class="shiki github-dark" data-language="rust"><code>x</code></pre>'),
    ).toEqual(["rust"]);
    expect(
      languages(
        '<div class="language-ruby highlighter-rouge"><div class="highlight"><pre class="highlight"><code>x</code></pre></div></div>',
      ),
    ).toEqual(["ruby"]);
    expect(
      languages(
        '<div class="highlight-python3 notranslate"><div class="highlight"><pre>x</pre></div></div>',
      ),
    ).toEqual(["python"]);
    expect(languages('<pre class="brush: js notranslate">x</pre>')).toEqual(["js"]);
    expect(languages('<pre class="brush:php">x</pre>')).toEqual(["php"]);
  });

  it("gives plain text no language", () => {
    expect(languages('<pre><code class="language-plaintext">x</code></pre>')).toEqual([null]);
    expect(
      languages('<div class="highlight-default"><div class="highlight"><pre>x</pre></div></div>'),
    ).toEqual([null]);
    expect(languages("<pre>x</pre>")).toEqual([null]);
  });

  it("ignores a human language on anything but the code", () => {
    expect(languageOf(box('<p lang="en">x</p>').firstElementChild!)).toBe("");
  });

  it("turns a CodeMirror editor into a code block", () => {
    const root = box(
      '<div class="cm-editor"><div class="cm-scroller"><div class="cm-gutters">1 2</div><div class="cm-content" data-language="javascript"><div class="cm-line">const a = 1;</div><div class="cm-line">a + 1;</div></div></div></div>',
    );
    markCodeLanguages(root);
    expect(root.innerHTML).toBe(
      '<pre data-lang="js"><code data-lang="js">const a = 1;\na + 1;</code></pre>',
    );
  });

  it("keeps line breaks written as <br>", () => {
    const root = box("<pre>a<br>b</pre>");
    normaliseCodeBlocks(root);
    expect(root.innerHTML).toBe("<pre><code>a\nb</code></pre>");
  });

  it("rebuilds blocks the editor can read, for HTML that skips Defuddle", () => {
    const root = box(
      '<div class="highlight highlight-source-ts"><pre class="x"><span class="pl-k">let</span> a</pre></div>',
    );
    normaliseCodeBlocks(root);
    expect(root.querySelector("pre")?.outerHTML).toBe(
      '<pre><code class="language-ts">let a</code></pre>',
    );
  });
});
