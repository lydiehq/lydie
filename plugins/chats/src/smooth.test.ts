import { describe, expect, it } from "bun:test";

import { advance, wordBoundary } from "./smooth.ts";

describe("advance", () => {
  it("works a backlog off quickly, and never past the end", () => {
    expect(advance(0, 600, 16)).toBe(58);
    expect(advance(590, 600, 1000)).toBe(600);
    expect(advance(600, 600, 16)).toBe(600);
  });
});

describe("wordBoundary", () => {
  it("does not show half a word that the next frame would finish", () => {
    expect(wordBoundary("hello world again", 8, 0)).toBe(6);
    expect(wordBoundary("hello world", 11, 0)).toBe(11);
  });

  it("still moves inside a long word", () => {
    expect(wordBoundary("hello extraordinarily", 12, 6)).toBe(12);
  });
});
