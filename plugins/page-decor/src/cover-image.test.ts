import { describe, expect, test } from "bun:test";

import { coverFileProblem, coverLink } from "./cover-image.ts";

describe("a link as a cover", () => {
  test("https links are kept, and assumed without a scheme", () => {
    expect(coverLink(" https://example.com/a.jpg?w=1600 ")).toBe(
      "https://example.com/a.jpg?w=1600",
    );
    expect(coverLink("example.com/a.jpg")).toBe("https://example.com/a.jpg");
  });

  test("anything else is not a link to an image", () => {
    for (const text of [
      "",
      "a mountain",
      "mountain",
      "http://example.com/a.jpg",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "file:///etc/hosts",
    ])
      expect(coverLink(text)).toBeNull();
  });
});

describe("a file as a cover", () => {
  test("images browsers draw are taken, also when only the name says so", () => {
    expect(coverFileProblem({ name: "a.png", type: "image/png" }, true)).toBeNull();
    expect(coverFileProblem({ name: "a.webp", type: "" }, true)).toBeNull();
  });

  test("other files are refused, and SVG in a cloud workspace", () => {
    for (const file of [
      { name: "a.pdf", type: "application/pdf" },
      { name: "a.heic", type: "image/heic" },
    ])
      expect(coverFileProblem(file, false)).toContain("PNG");
    expect(coverFileProblem({ name: "a.svg", type: "image/svg+xml" }, false)).toBeNull();
    expect(coverFileProblem({ name: "a.svg", type: "image/svg+xml" }, true)).toContain("a.svg");
  });
});
