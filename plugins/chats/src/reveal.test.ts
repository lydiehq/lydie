import { describe, expect, it } from "bun:test";

import { pace, REVEAL_MS, revealPosition, wordRanges } from "./reveal.ts";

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

describe("revealPosition", () => {
  const run = { startedAt: 1000, stepMs: 20, totalMs: 100, ends: [5, 9, 14] };

  it("is where the newest revealed piece ends", () => {
    expect(revealPosition(run, 1000)).toBe(5);
    expect(revealPosition(run, 1025)).toBe(9);
    // The last piece is still fading in.
    expect(revealPosition(run, 1090)).toBe(14);
  });

  it("is nowhere once the reveal is over", () => {
    expect(revealPosition(run, 1100)).toBeNull();
    expect(revealPosition({ ...run, ends: [] }, 1000)).toBeNull();
  });
});
