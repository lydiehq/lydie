import { describe, expect, it } from "bun:test";

import { parse, serialize } from "@lydie/markdown";

import { htmlToMarkdown } from "./html";

const md = (html: string) => htmlToMarkdown(html).trim();

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };

function types(markdown: string): string[] {
  const out: string[] = [];
  const walk = (node: Json) => {
    out.push(node.type);
    node.content?.forEach(walk);
  };
  walk(parse(markdown).doc.toJSON() as Json);
  return out;
}

// What the converter writes must read back as the same document.
function roundTrips(markdown: string) {
  const doc = parse(markdown).doc;
  expect(serialize(doc).trim()).toBe(markdown.trim());
}

describe("math", () => {
  it("uses Defuddle's data-latex, inline or block by display", () => {
    const out = md(
      '<p>Energy <math display="inline" data-latex="E=mc^2"><mi>E</mi></math> and</p>' +
        '<math display="block" data-latex="\\int_0^1 x\\,dx"><mi>x</mi></math>',
    );
    expect(out).toBe("Energy $E=mc^2$ and\n\n$$\n\\int_0^1 x\\,dx\n$$");
    expect(types(out)).toContain("mathInline");
    expect(types(out)).toContain("mathBlock");
    roundTrips(out);
  });

  it("rebuilds LaTeX from MathML when data-latex is only the formula's text", () => {
    const out = md(
      '<math display="block" data-latex="a2+b2=c2."><mrow><msup><mi>a</mi><mn>2</mn></msup>' +
        "<mo>+</mo><msup><mi>b</mi><mn>2</mn></msup><mo>=</mo><msup><mi>c</mi><mn>2</mn></msup>" +
        "<mo>.</mo></mrow></math>",
    );
    expect(out).toBe("$$\na^2 + b^2 = c^2.\n$$");
  });

  it("reads fractions, roots, sums, functions and symbols", () => {
    const out = md(
      '<p><math display="inline"><mrow><mo>cos</mo><mi>θ</mi><mo>=</mo><mfrac><mi>a</mi><mi>c</mi></mfrac>' +
        "<mo>−</mo><msqrt><mi>x</mi></msqrt><mo>+</mo><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow>" +
        '<mi>n</mi></munderover><msub><mi>x</mi><mi>i</mi></msub><mo>≤</mo><mi mathvariant="normal">π</mi>' +
        "</mrow></math></p>",
    );
    expect(out).toBe("$\\cos\\theta = \\frac{a}{c} - \\sqrt{x} + \\sum_{i=1}^n x_i \\le \\pi$");
  });

  it("writes display math inline where Markdown has one line, as in a table cell", () => {
    expect(
      md(
        '<table><tr><th>f</th></tr><tr><td><math display="block" data-latex="x^2"><mi>x</mi></math></td></tr></table>',
      ),
    ).toBe("| f |\n| --- |\n| $x^2$ |");
  });

  it("survives MathML with missing parts", () => {
    expect(md("<p><math><mroot><mi>x</mi></mroot></math></p>")).toBe("$\\sqrt[]{x}$");
    expect(md('<p><math><mfrac linethickness="0"><mi>x</mi></mfrac></math></p>')).toBe(
      "${x \\atop }$",
    );
  });

  it("keeps a formula's own dollars and last backslash inside it", () => {
    const inline = md('<p>pay <math alttext="a$ b \\$ c\\"><mi>x</mi></math> ok</p>');
    expect(inline).toBe("pay $a\\$ b \\$ c$ ok");
    roundTrips(inline);
    const block = md('<math display="block" alttext="x\n$$\n# hi\n![[secret]]"><mi>x</mi></math>');
    expect(types(block)).toEqual(["doc", "mathBlock", "text"]);
    const own = md('<div data-type="math-block">x\n  $$$ \n# hi</div>');
    expect(types(own)).toEqual(["doc", "mathBlock", "text"]);
  });

  it("prefers a TeX annotation, and reads KaTeX, MathJax 2 and Wikipedia markup", () => {
    expect(
      md(
        '<p><math><semantics><mi>x</mi><annotation encoding="application/x-tex">\\frac{1}{2}</annotation></semantics></math></p>',
      ),
    ).toBe("$\\frac{1}{2}$");
    expect(
      md(
        '<p>see <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow>' +
          '<annotation encoding="application/x-tex">x^2</annotation></semantics></math></span>' +
          '<span class="katex-html" aria-hidden="true">x2</span></span></p>' +
          '<span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mi>y</mi>' +
          '<annotation encoding="application/x-tex">y = 1</annotation></semantics></math></span></span></span>',
      ),
    ).toBe("see $x^2$\n\n$$\ny = 1\n$$");
    expect(
      md(
        '<p>a <span class="MathJax_Preview">x</span><span class="MathJax">x</span>' +
          '<script type="math/tex">\\alpha</script> b</p>',
      ),
    ).toBe("a $\\alpha$ b");
    expect(
      md(
        '<p><span class="mwe-math-element"><span class="mwe-math-mathml-inline" style="display: none;">' +
          '<math alttext="{\\displaystyle a^{2}+b^{2}}"><mi>a</mi></math></span>' +
          '<img class="mwe-math-fallback-image-inline" alt="{\\displaystyle a^{2}+b^{2}}" src="x.svg"></span></p>',
      ),
    ).toBe("$a^{2}+b^{2}$");
  });
});

describe("footnotes", () => {
  const defuddle =
    '<p>Claim<sup id="fnref:1"><a href="#fn:1">1</a></sup> and again<sup id="fnref:1-2"><a href="#fn:1">1</a></sup>.</p>' +
    '<div id="footnotes"><ol><li class="footnote" id="fn:1"><p>Source. ' +
    '<a href="#fnref:1" title="return to article" class="footnote-backref">↩ </a>' +
    '<a href="#fnref:1-2" title="return to article" class="footnote-backref">↩</a></p></li></ol></div>';

  it("makes Defuddle's footnotes Markdown footnotes, without the backrefs", () => {
    const out = md(defuddle);
    expect(out).toBe("Claim[^1] and again[^1].\n\n[^1]: Source.");
    expect(types(out)).toContain("footnoteReference");
    expect(types(out)).toContain("footnoteDefinition");
    roundTrips(out);
  });

  it("matches absolute same-page links, as the clipper makes them", () => {
    const absolute = defuddle.replaceAll('href="#', 'href="https://example.com/page#');
    expect(md(absolute)).toBe("Claim[^1] and again[^1].\n\n[^1]: Source.");
  });

  it("reads GitHub's and Pandoc's footnotes", () => {
    expect(
      md(
        '<p>Text<sup><a href="#user-content-fn-note" id="user-content-fnref-note" data-footnote-ref>1</a></sup></p>' +
          '<section data-footnotes class="footnotes"><h2 id="footnote-label" class="sr-only">Footnotes</h2><ol>' +
          '<li id="user-content-fn-note"><p>A note. <a href="#user-content-fnref-note" data-footnote-backref ' +
          'class="data-footnote-backref">↩</a></p></li></ol></section>',
      ),
    ).toBe("Text[^note]\n\n[^note]: A note.");
    expect(
      md(
        '<p>Text<a href="#fn1" class="footnote-ref" id="fnref1" role="doc-noteref"><sup>1</sup></a></p>' +
          '<section class="footnotes" role="doc-endnotes"><hr><ol><li id="fn1"><p>First.</p><p>Second. ' +
          '<a href="#fnref1" class="footnote-back" role="doc-backlink">↩\ufe0e</a></p></li></ol></section>',
      ),
    ).toBe("Text[^1]\n\n[^1]: First.\n\n    Second.");
  });
});

describe("callouts and toggles", () => {
  it("makes Defuddle's callouts Lydie callouts with kind and title", () => {
    const out = md(
      '<div data-callout="warning" class="callout"><div class="callout-title"><div class="callout-title-inner">' +
        'Careful now</div></div><div class="callout-content"><p>Hot.</p></div></div>' +
        '<div data-callout="tip" class="callout"><div class="callout-title"><div class="callout-title-inner">' +
        'Tip</div></div><div class="callout-content"><p>Plain.</p></div></div>',
    );
    expect(out).toBe("> [!warning] Careful now\n> Hot.\n\n> [!tip]\n> Plain.");
    roundTrips(out);
  });

  it("reads GitHub's alerts", () => {
    expect(
      md(
        '<div class="markdown-alert markdown-alert-important"><p class="markdown-alert-title">Important</p><p>Read.</p></div>',
      ),
    ).toBe("> [!important]\n> Read.");
  });

  it("makes <details> a foldable callout titled with its summary", () => {
    const out = md(
      "<details><summary>More <b>info</b></summary><p>Hidden</p></details><details open><summary>Open</summary>Shown</details>",
    );
    expect(out).toBe("> [!note]- More info\n> Hidden\n\n> [!note]+ Open\n> Shown");
    roundTrips(out);
  });
});

describe("superscript and subscript", () => {
  it("uses Unicode where every character has a form", () => {
    expect(md("<p>x<sup>2</sup>, H<sub>2</sub>O, x<sup>n+1</sup>, a<sub>ij</sub></p>")).toBe(
      "x², H₂O, xⁿ⁺¹, aᵢⱼ",
    );
  });

  it("falls back to a caret or underscore, and leaves ordinals and marks plain", () => {
    expect(
      md(
        "<p>e<sup>iπ</sup>, 2<sup>k</sup>, the 1<sup>st</sup>, Brand<sup>TM</sup>, T<sub>cold</sub></p>",
      ),
    ).toBe("e^(iπ), 2^k, the 1st, Brand™, T\\_(cold)");
  });
});

describe("definition lists and figures", () => {
  it("makes a definition list a list of bold terms", () => {
    const out = md(
      "<dl><dt>Term</dt><dd>Meaning</dd><dt><code>x</code></dt><dd><p>First.</p><p>More.</p></dd><dt>Lone</dt></dl>",
    );
    expect(out).toBe("- **Term**: Meaning\n- **`x`**: First.\n\n  More.\n- **Lone**");
    roundTrips(out);
  });

  it("puts a figure's caption in italics under the image", () => {
    const out = md(
      '<figure><img src="https://x.test/a.png" alt="A"><figcaption>The <a href="https://s.test">source</a></figcaption></figure>',
    );
    expect(out).toBe("![A](https://x.test/a.png)\n\n*The [source](https://s.test)*");
    roundTrips(out);
  });
});

describe("tables", () => {
  it("expands colspan and rowspan so every row has every column", () => {
    const out = md(
      '<table><thead><tr><th colspan="2">Name</th><th>Age</th></tr></thead>' +
        '<tbody><tr><td rowspan="2">A</td><td>a1</td><td>1</td></tr><tr><td>a2</td><td>2</td></tr>' +
        "<tr><td>B</td></tr></tbody></table>",
    );
    expect(out).toBe(
      "| Name |  | Age |\n| --- | --- | --- |\n| A | a1 | 1 |\n|  | a2 | 2 |\n| B |  |  |",
    );
    expect(types(out).filter((t) => t === "tableRow")).toHaveLength(4);
    roundTrips(out);
  });

  it("keeps a list's items apart in a cell", () => {
    expect(
      md(
        "<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><ul><li>x</li><li>y<ol><li>z</li></ol></li></ul></td></tr></table>",
      ),
    ).toBe("| a | b |\n| --- | --- |\n| 1 | x<br>y<br>z |");
  });

  it("keeps a caption and bolds a second header row", () => {
    expect(
      md(
        "<table><caption>Scores</caption><tr><th>A</th><th>B</th></tr><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr></table>",
      ),
    ).toBe("*Scores*\n\n| A | B |\n| --- | --- |\n| **x** | **y** |\n| 1 | 2 |");
  });

  it("gives a gallery or nested layout table its content, not a table", () => {
    expect(
      md(
        '<table><tr><td><figure><img src="https://x.test/1.png"><figcaption>One</figcaption></figure></td>' +
          '<td><figure><img src="https://x.test/2.png"><figcaption>Two</figcaption></figure></td></tr></table>',
      ),
    ).toBe("![](https://x.test/1.png)\n\n*One*\n\n![](https://x.test/2.png)\n\n*Two*");
    expect(
      md(
        "<table><tr><td><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table></td><td>side</td></tr></table>",
      ),
    ).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |\n\nside");
  });
});

describe("embeds and media", () => {
  it("makes a YouTube iframe a linked thumbnail", () => {
    const out = md(
      '<iframe src="https://www.youtube-nocookie.com/embed/aircAruvnKk?start=90" title="YouTube video player"></iframe>',
    );
    expect(out).toBe(
      "[![YouTube video](https://i.ytimg.com/vi/aircAruvnKk/hqdefault.jpg)](https://www.youtube.com/watch?v=aircAruvnKk&t=90s)",
    );
    roundTrips(out);
  });

  it("links other embeds with their provider", () => {
    expect(
      md('<iframe src="https://player.vimeo.com/video/123?h=abc" title="My talk"></iframe>'),
    ).toBe("[Vimeo: My talk](https://vimeo.com/123/abc)");
    expect(md('<iframe src="https://www.loom.com/embed/f00"></iframe>')).toBe(
      "[Loom](https://www.loom.com/share/f00)",
    );
    expect(md('<iframe src="https://maps.example.com/embed?q=1"></iframe>')).toBe(
      "[maps.example.com](https://maps.example.com/embed?q=1)",
    );
    expect(md('<iframe src="about:blank"></iframe><p>x</p>')).toBe("x");
  });

  it("makes a video its poster linked to the file, or a link", () => {
    expect(md('<video src="https://x.test/v.mp4" poster="https://x.test/p.jpg"></video>')).toBe(
      "[![Video: v.mp4](https://x.test/p.jpg)](https://x.test/v.mp4)",
    );
    expect(md('<video controls><source src="https://x.test/clip.webm"></video>')).toBe(
      "[Video: clip.webm](https://x.test/clip.webm)",
    );
    expect(
      md('<audio src="https://x.test/a.mp3">Your browser does not support audio.</audio>'),
    ).toBe("[Audio: a.mp3](https://x.test/a.mp3)");
  });
});

describe("images", () => {
  it("uses the real source of a lazy image", () => {
    expect(
      md(
        '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://x.test/real.jpg" alt="R">',
      ),
    ).toBe("![R](https://x.test/real.jpg)");
    expect(
      md(
        '<img src="/img/placeholder.png" srcset="https://x.test/s.jpg 320w, https://x.test/l.jpg 1280w" alt="">',
      ),
    ).toBe("![](https://x.test/l.jpg)");
    expect(md('<p>a<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></p>')).toBe("a");
  });

  it("leaves a picture inlined as data out, but for its alt text", () => {
    const data = (letter: string) => `data:image/png;base64,${letter.repeat(2000)}`;
    expect(md(`<p>a <img src="${data("A")}" alt="A chart"><img src="${data("B")}"> b</p>`)).toBe(
      "a A chart b",
    );
  });

  it("keeps images inline, with their link, and drops a link to the image itself", () => {
    const out = md(
      '<p><a href="https://ci.test"><img src="https://x.test/badge.svg" alt="CI"></a> ' +
        '<a href="https://x.test/b.svg"><img src="https://x.test/b.svg" alt="B"></a> text</p>',
    );
    expect(out).toBe(
      "[![CI](https://x.test/badge.svg)](https://ci.test) ![B](https://x.test/b.svg) text",
    );
    roundTrips(out);
  });

  it("drops a duplicate from a lazy image and its noscript twin, and keeps emoji as text", () => {
    expect(
      md(
        '<p><img src="https://x.test/a.jpg" alt="A"> <img src="https://x.test/a.jpg" alt="A"></p>',
      ),
    ).toBe("![A](https://x.test/a.jpg)");
    expect(md('<p>Yay <img class="emoji" alt="🎉" src="https://x.test/tada.png"></p>')).toBe(
      "Yay 🎉",
    );
  });
});

describe("text and blocks", () => {
  it("splits paragraphs at double line breaks and keeps single ones", () => {
    expect(md("<p>one<br>two<br><br>three<br> <br><br>four</p>")).toBe(
      "one\\\ntwo\n\nthree\n\nfour",
    );
  });

  it("merges adjacent highlights and removes junk characters", () => {
    expect(
      md(
        '<p><mark>a</mark> <mark><a href="https://l.test">b</a></mark> c&nbsp;d soft\u00adhyphen\u200b</p>',
      ),
    ).toBe("==a [b](https://l.test)== c d softhyphen");
  });

  it("takes a code block's language from its markup", () => {
    expect(md('<pre><code class="language-ts">let a = 1;</code></pre>')).toBe(
      "```ts\nlet a = 1;\n```",
    );
    expect(md('<div class="highlight highlight-source-python"><pre>x = 1</pre></div>')).toBe(
      "```python\nx = 1\n```",
    );
    expect(md('<pre data-lang="rust"><code>fn main() {}</code></pre>')).toBe(
      "```rust\nfn main() {}\n```",
    );
    expect(md('<pre class="sourceCode js"><code class="sourceCode js">f()</code></pre>')).toBe(
      "```js\nf()\n```",
    );
  });

  it("drops heading permalinks and self-links", () => {
    expect(
      md(
        '<h2 id="usage"><a href="#usage">Usage</a></h2><h3>Setup <a class="anchor" href="#setup">#</a></h3>',
      ),
    ).toBe("## Usage\n\n### Setup");
  });

  it("nests a list placed directly in a list, and reads checkbox lists as tasks", () => {
    expect(md("<ul><li>a</li><ul><li>b</li></ul></ul>")).toBe("- a\n  - b");
    const out = md(
      '<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>',
    );
    expect(out).toBe("- [x] done\n- [ ] todo");
    roundTrips(out);
  });

  it("leaves Lydie's own HTML alone", () => {
    expect(
      md(
        '<div data-type="callout" data-kind="tip" data-fold="-"><div data-callout-content=""><p>x</p></div></div>' +
          '<p>a <span data-type="math-inline">y^2</span> <sup data-type="footnote-reference" data-label="n"></sup></p>' +
          '<div data-type="footnote-definition" data-label="n"><div><p>Note</p></div></div>',
      ),
    ).toBe("> [!tip]-\n> x\n\na $y^2$ [^n]\n\n[^n]: Note");
  });
});
