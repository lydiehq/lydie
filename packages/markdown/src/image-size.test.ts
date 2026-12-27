import { expect, test } from "bun:test";

import {
  imageWidthOf,
  joinImageAlt,
  readImageAlias,
  splitImageAlt,
  withImageWidth,
  writeImageAlias,
} from "./image-size";
import { parse, serialize } from "./index";

test("an embed's alias is a width when it is a number, with or without a height", () => {
  expect(imageWidthOf("300")).toBe(300);
  expect(imageWidthOf(" 300x200 ")).toBe(300);
  expect(imageWidthOf("0")).toBeNull();
  expect(imageWidthOf("A cat")).toBeNull();
  expect(imageWidthOf("300px")).toBeNull();
  expect(imageWidthOf(null)).toBeNull();
});

test("an embed's alias may name an alignment before its width, as Obsidian's snippets write it", () => {
  expect(readImageAlias("right|300")).toEqual({ alt: "", align: "right", width: 300 });
  expect(readImageAlias(" center | 100 ")).toEqual({ alt: "", align: "center", width: 100 });
  expect(readImageAlias("center")).toEqual({ alt: "", align: "center", width: null });
  expect(readImageAlias("A cat|left|300")).toEqual({ alt: "A cat", align: "left", width: 300 });
  expect(readImageAlias("Righteous")).toEqual({ alt: "Righteous", align: null, width: null });
});

test("an alt text ends in its alignment and width, and its first part is always text", () => {
  expect(splitImageAlt("A cat|300")).toEqual({ alt: "A cat", align: null, width: 300 });
  expect(splitImageAlt("|300x200")).toEqual({ alt: "", align: null, width: 300 });
  expect(splitImageAlt("A cat|right|300")).toEqual({ alt: "A cat", align: "right", width: 300 });
  expect(splitImageAlt("|center")).toEqual({ alt: "", align: "center", width: null });
  expect(splitImageAlt("right")).toEqual({ alt: "right", align: null, width: null });
  expect(splitImageAlt("a | b")).toEqual({ alt: "a | b", align: null, width: null });
  expect(splitImageAlt(null)).toEqual({ alt: "", align: null, width: null });
});

test("alignment and width are written back after the text, and only when set", () => {
  expect(writeImageAlias({ alt: "", align: "right", width: 300.4 })).toBe("right|300");
  expect(writeImageAlias({ alt: "A cat", align: null, width: 300 })).toBe("A cat|300");
  expect(writeImageAlias({ alt: "", align: null, width: null })).toBeNull();
  expect(joinImageAlt({ alt: "A cat", align: "center", width: null })).toBe("A cat|center");
  expect(joinImageAlt({ alt: "", align: "right", width: 80 })).toBe("|right|80");
});

test("a width replaces the one an alt text has, keeps its alignment, and null removes it", () => {
  expect(withImageWidth("A cat", 240.4)).toBe("A cat|240");
  expect(withImageWidth("A cat|300", 120)).toBe("A cat|120");
  expect(withImageWidth("A cat|right|300", 120)).toBe("A cat|right|120");
  expect(withImageWidth("A cat|300", null)).toBe("A cat");
  expect(withImageWidth(null, 80)).toBe("|80");
});

test("both ways of writing a width and an alignment survive a save", () => {
  const markdown = "![[pic.png|right|300]]\n\n![A cat|center|240](cat.png)\n";
  expect(serialize(parse(markdown).doc)).toBe(markdown);
});
