import { describe, expect, test } from "bun:test";

import { htmlHasText, pasteIsFiles } from "./file-drop.ts";

function clipboard(files: string[], data: Record<string, string> = {}) {
  return {
    files: files.map((name) => ({ name }) as File),
    getData: (type: string) => data[type] ?? "",
  } as unknown as DataTransfer;
}

describe("htmlHasText", () => {
  test("an image alone, or markup around nothing, is not text", () => {
    expect(htmlHasText('<meta charset="utf-8"><img src="https://example.com/a.png">')).toBeFalse();
    expect(htmlHasText("<div>&nbsp;</div>")).toBeFalse();
    expect(htmlHasText("")).toBeFalse();
  });

  test("Word's style sheets and comments are not text; its paragraphs are", () => {
    const word =
      "<html><head><style>p.MsoNormal { margin: 0 }</style></head><body><!--[if gte mso 9]>x<![endif]-->";
    expect(htmlHasText(`${word}<img src="x"></body></html>`)).toBeFalse();
    expect(htmlHasText(`${word}<p class="MsoNormal">Quarterly plan</p></body></html>`)).toBeTrue();
  });
});

describe("pasteIsFiles", () => {
  test("a screenshot, a copied image, or a file copied in the Finder", () => {
    expect(pasteIsFiles(clipboard(["image.png"]))).toBeTrue();
    expect(pasteIsFiles(clipboard(["a.png"], { "text/html": '<img src="https://x/a.png">' }))).toBe(
      true,
    );
    expect(pasteIsFiles(clipboard(["spec.pdf"], { "text/plain": "spec.pdf" }))).toBeTrue();
  });

  test("text with a picture of it, or no files, is the editor's paste", () => {
    expect(
      pasteIsFiles(clipboard(["image.png"], { "text/html": "<p>Quarterly plan</p>" })),
    ).toBeFalse();
    expect(pasteIsFiles(clipboard([], { "text/plain": "hello" }))).toBeFalse();
    expect(pasteIsFiles(null)).toBeFalse();
  });
});
