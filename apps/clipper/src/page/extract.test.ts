import { describe, expect, it } from "bun:test";

import { absolutise, extractPage, readJsonLd } from "./extract.ts";

function documentOf(html: string, url = "https://example.com/blog/post"): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const base = doc.createElement("base");
  base.href = url;
  doc.head.prepend(base);
  return doc;
}

describe("the page reader", () => {
  it("resolves links and images against the page", () => {
    const html = absolutise(
      '<p><a href="/about">About</a><img data-src="img/a.png" srcset="x 2x"></p>',
      "https://example.com/blog/post",
    );
    expect(html).toBe(
      '<p><a href="https://example.com/about">About</a><img data-src="img/a.png" src="https://example.com/blog/img/a.png"></p>',
    );
  });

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
});
