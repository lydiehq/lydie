import { describe, expect, it } from "bun:test";

import { pace, REVEAL_MS, wordRanges } from "./reveal.ts";

describe("wordRanges", () => {
  it("covers every character once, a word with the space after it", () => {
    const text = "First the old  town, then\tthe river.";
    const ranges = wordRanges(text);
    expect(ranges.map(([from, to]) => text.slice(from, to))).toEqual([
      "First ",
      "the ",
      "old  ",
      "town, ",
      "then\t",
      "the ",
      "river.",
    ]);
    expect(wordRanges("   ")).toEqual([]);
  });
});

describe("pace", () => {
  it("shows a page in about the same time, however long it is", () => {
    expect(pace(200).stepMs).toBe(REVEAL_MS / 200);
    expect(pace(200).totalMs).toBeLessThan(REVEAL_MS + 400);
  });

  it("does not crawl through a short page or blur through a long one", () => {
    expect(pace(10).stepMs).toBe(32);
    expect(pace(5000).stepMs).toBe(5);
  });
});
