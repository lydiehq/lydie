import { expect, test } from "bun:test";

import { imageWidthOf, splitImageAlt, withImageWidth } from "./image-size";
import { parse, serialize } from "./index";

test("an embed's alias is a width when it is a number, with or without a height", () => {
  expect(imageWidthOf("300")).toBe(300);
  expect(imageWidthOf(" 300x200 ")).toBe(300);
  expect(imageWidthOf("0")).toBeNull();
  expect(imageWidthOf("A cat")).toBeNull();
  expect(imageWidthOf("300px")).toBeNull();
  expect(imageWidthOf(null)).toBeNull();
});

test("an alt text ends in its width", () => {
  expect(splitImageAlt("A cat|300")).toEqual({ alt: "A cat", width: 300 });
  expect(splitImageAlt("|300x200")).toEqual({ alt: "", width: 300 });
  expect(splitImageAlt("a | b")).toEqual({ alt: "a | b", width: null });
  expect(splitImageAlt(null)).toEqual({ alt: "", width: null });
});

test("a width replaces the one an alt text has, and null removes it", () => {
  expect(withImageWidth("A cat", 240.4)).toBe("A cat|240");
  expect(withImageWidth("A cat|300", 120)).toBe("A cat|120");
  expect(withImageWidth("A cat|300", null)).toBe("A cat");
  expect(withImageWidth(null, 80)).toBe("|80");
});

test("both ways of writing a width survive a save", () => {
  const markdown = "![[pic.png|300]]\n\n![A cat|240](cat.png)\n";
  expect(serialize(parse(markdown).doc)).toBe(markdown);
});
