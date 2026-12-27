import { describe, expect, it } from "bun:test";

import { extractPage, readJsonLd, titleOf } from "./extract.ts";

function documentOf(html: string, url = "https://example.com/blog/post"): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const base = doc.createElement("base");
  base.href = url;
  doc.head.prepend(base);
  return doc;
}

describe("the page reader", () => {
  it("reads JSON-LD, flattening arrays and @graph, and skips broken blocks", () => {
    const doc = documentOf(`<html><head>
      <script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":"Recipe"}]}</script>
      <script type="application/ld+json">[{"@type":"Person"}]</script>
      <script type="application/ld+json">{ broken</script>
    </head><body></body></html>`);
    expect(readJsonLd(doc).map((v) => (v as { "@type"?: string })["@type"])).toEqual([
      undefined,
      "WebSite",
      "Recipe",
      "Person",
    ]);
  });

  it("finds the article and leaves the page as it was", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const doc = documentOf(`<html><head><title>A post | Example</title>
      <meta property="og:site_name" content="Example">
      <script>window.x = 1</script></head>
      <body><nav><a href="/">Home</a></nav>
      <article><h1>A post</h1><p>${words}</p><p><img src="/a.png" alt="A"></p></article>
      </body></html>`);
    const page = extractPage(doc);
    expect(page.site).toBe("Example");
    expect(page.contentHtml).toContain("word199");
    expect(page.contentHtml).toContain('src="https://example.com/a.png"');
    expect(page.wordCount).toBeGreaterThan(150);
    expect(page.selectionHtml).toBe("");
    expect(doc.querySelectorAll("script").length).toBe(1);
  });

  it("prepares the copy: code languages, full-size images, links without tracking", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const doc = documentOf(`<html><head><title>Code</title></head><body><article>
      <h1>Code</h1><p>${words}</p>
      <div class="highlight highlight-source-js"><pre>const a = 1;</pre></div>
      <p><img src="/s.png" srcset="/s.png 1x, /l.png 2x" alt="Chart"></p>
      <p>See <a href="/b?utm_source=feed&amp;id=2">this</a> and <a href="#intro">the intro</a>.</p>
      </article></body></html>`);
    const page = extractPage(doc);
    expect(page.contentHtml).toContain('class="language-js"');
    expect(page.contentHtml).toContain('src="https://example.com/l.png"');
    expect(page.contentHtml).toContain('href="https://example.com/b?id=2"');
    expect(page.contentHtml).toContain('href="https://example.com/blog/post#intro"');
    expect(page.partial).toBe(false);
  });

  it("keeps the last paragraph of a free article that sounds like a teaser", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const last = "Subscribe to the feed to continue reading about migrations.";
    const { contentHtml } = extractPage(
      documentOf(`<html><head><title>A post</title></head><body>
        <article><h1>A post</h1><p>${words}</p><p>${words}</p><p>${last}</p></article></body></html>`),
    );
    expect(contentHtml).toContain(last);
  });

  it("leaves the site's name out of the title", () => {
    expect(titleOf("A post | Example", "Example")).toBe("A post");
    expect(titleOf("A post - The Example", "the example")).toBe("A post");
    expect(titleOf("Mini to Maestro, Part 1 (Published 2022)", "The New York Times")).toBe(
      "Mini to Maestro, Part 1",
    );
    expect(titleOf("Example", "Example")).toBe("Example");
    expect(titleOf("Pros - cons", "Example")).toBe("Pros - cons");
  });

  it("falls back to the page's own metadata when the article can't be read", () => {
    const doc = documentOf(`<html><head><title>Fallback</title>
      <meta property="og:title" content="A title">
      <meta property="og:description" content="About it">
      <meta property="article:published_time" content="2026-11-02T08:00:00Z">
      </head><body></body></html>`);
    const page = extractPage(doc);
    expect(page.title).toBe("A title");
    expect(page.published.slice(0, 10)).toBe("2026-11-02");
    expect(page.contentHtml).toBe("");
  });
});
