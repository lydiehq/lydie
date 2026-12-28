import { describe, expect, it } from "bun:test";

import { absoluteUrl, resolveFragmentLinks, resolveLinks, withoutTracking } from "./urls.ts";

const PAGE = "https://example.com/blog/post";

describe("urls", () => {
  it("drops click tracking and keeps what the link is", () => {
    expect(withoutTracking("https://x.com/a?utm_source=tw&utm_medium=social&id=4&fbclid=abc")).toBe(
      "https://x.com/a?id=4",
    );
    expect(withoutTracking("https://x.com/search?q=utm")).toBe("https://x.com/search?q=utm");
    expect(withoutTracking("https://x.com/a?utm_source=x#top")).toBe("https://x.com/a#top");
    expect(absoluteUrl("../img/a.png", PAGE)).toBe("https://example.com/img/a.png");
  });

  it("makes links absolute but leaves same-page links for Defuddle", () => {
    const box = document.createElement("div");
    box.innerHTML = '<a href="/about">a</a><a href="#fn1">1</a><a href="mailto:a@b.c">m</a>';
    resolveLinks(box, PAGE);
    expect(box.innerHTML).toBe(
      '<a href="https://example.com/about">a</a><a href="#fn1">1</a><a href="mailto:a@b.c">m</a>',
    );
  });

  it("points same-page links back at the page unless their target came along", () => {
    const box = document.createElement("div");
    box.innerHTML =
      '<p><a href="#history">History</a><sup id="fnref:1"><a href="#fn:1">1</a></sup></p><ol><li id="fn:1">Note <a href="#fnref:1">↩</a></li></ol>';
    resolveFragmentLinks(box, PAGE);
    expect(box.querySelector("p a")?.getAttribute("href")).toBe(`${PAGE}#history`);
    expect(box.querySelector("sup a")?.getAttribute("href")).toBe("#fn:1");
    expect(box.querySelector("li a")?.getAttribute("href")).toBe("#fnref:1");
  });
});
