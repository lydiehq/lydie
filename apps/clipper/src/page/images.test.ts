import { describe, expect, it } from "bun:test";

import { bestCandidate, isPlaceholder, parseSrcset, resolveImages } from "./images.ts";

const BASE = "https://example.com/blog/post";

function resolved(html: string): string {
  const box = document.createElement("div");
  box.innerHTML = html;
  resolveImages(box, BASE);
  return box.innerHTML;
}

describe("srcset", () => {
  it("parses widths, densities and URLs with commas in them", () => {
    expect(parseSrcset("a.jpg 480w, b.jpg 1080w")).toEqual([
      { url: "a.jpg", width: 480 },
      { url: "b.jpg", width: 1080 },
    ]);
    expect(parseSrcset("a.jpg, b.jpg 2x")).toEqual([
      { url: "a.jpg", density: 1 },
      { url: "b.jpg", density: 2 },
    ]);
    expect(
      parseSrcset(
        "https://cdn.x/fetch/w_424,c_limit/a.png 424w, https://cdn.x/fetch/w_848,c_limit/a.png 848w",
      ),
    ).toEqual([
      { url: "https://cdn.x/fetch/w_424,c_limit/a.png", width: 424 },
      { url: "https://cdn.x/fetch/w_848,c_limit/a.png", width: 848 },
    ]);
  });

  it("picks the widest candidate up to 2000px, else the highest density", () => {
    expect(bestCandidate(parseSrcset("s.jpg 640w, m.jpg 1600w, l.jpg 4000w"))).toBe("m.jpg");
    expect(bestCandidate(parseSrcset("l.jpg 4000w, xl.jpg 6000w"))).toBe("l.jpg");
    expect(bestCandidate(parseSrcset("a.jpg 1x, b.jpg 3x, c.jpg 2x"))).toBe("b.jpg");
  });
});

describe("resolveImages", () => {
  it("takes the srcset's best over a small src, absolute, without the srcset", () => {
    expect(
      resolved('<img src="/250px-a.png" srcset="/500px-a.png 2x, /375px-a.png 1.5x" alt="A">'),
    ).toBe('<img src="https://example.com/500px-a.png" alt="A">');
  });

  it("reads <picture> sources and removes them", () => {
    expect(
      resolved(
        '<picture><source type="image/webp" srcset="/a-800.webp 800w, /a-1600.webp 1600w"><img src="/a-400.jpg"></picture>',
      ),
    ).toBe('<picture><img src="https://example.com/a-1600.webp"></picture>');
  });

  it("never keeps a placeholder over a lazy-loaded source", () => {
    expect(resolved('<img src="data:image/gif;base64,R0lGOD" data-src="/real.jpg">')).toBe(
      '<img src="https://example.com/real.jpg">',
    );
    expect(resolved('<img src="/img/blank.gif" data-lazy-src="/real.jpg">')).toBe(
      '<img src="https://example.com/real.jpg">',
    );
    expect(resolved('<img src="/lazy-placeholder.png" data-original="/real.jpg">')).toBe(
      '<img src="https://example.com/real.jpg">',
    );
    expect(
      resolved('<img src="data:image/svg+xml,%3Csvg%3E" data-srcset="/r-1x.jpg 1x, /r-2x.jpg 2x">'),
    ).toBe('<img src="https://example.com/r-2x.jpg">');
  });

  it("leaves an image with nothing better than a placeholder to Defuddle", () => {
    expect(resolved('<img src="data:image/gif;base64,R0lGOD">')).toBe(
      '<img src="data:image/gif;base64,R0lGOD">',
    );
  });

  it("drops click tracking from image URLs", () => {
    expect(
      resolved('<img src="/a.jpg?w=800&utm_source=en.wikipedia.org&utm_campaign=parser">'),
    ).toBe('<img src="https://example.com/a.jpg?w=800">');
  });

  it("knows a placeholder", () => {
    expect(isPlaceholder("data:image/png;base64,iVBOR")).toBe(true);
    expect(isPlaceholder("https://x.com/static/spacer.gif")).toBe(true);
    expect(isPlaceholder("https://x.com/images/1x1.png")).toBe(true);
    expect(isPlaceholder("https://x.com/photos/lazy-river.jpg")).toBe(false);
    expect(isPlaceholder("https://x.com/photos/cat.jpg")).toBe(false);
  });
});
