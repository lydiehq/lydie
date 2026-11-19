import { describe, expect, it } from "bun:test";

import { insertedPassages, insertedWords, MAX_EDIT_MARKS, MAX_MARK_QUOTE } from "./pencil.ts";

const passages = (before: string, after: string) =>
  insertedPassages(before, after).map((r) => after.slice(r.start, r.end));

describe("insertedWords", () => {
  it("flags the words of the new text that are not in the old one", () => {
    expect(insertedWords(["a", "b", "c"], ["a", "x", "b", "c", "y"])).toEqual([
      false,
      true,
      false,
      false,
      true,
    ]);
  });

  it("flags nothing for a deletion and everything for a new text", () => {
    expect(insertedWords(["a", "b", "c"], ["a", "c"])).toEqual([false, false]);
    expect(insertedWords([], ["a", "b"])).toEqual([true, true]);
  });
});

describe("insertedPassages", () => {
  it("finds a sentence written into a paragraph and a paragraph added at the end", () => {
    const before = "The plan is ready.\nWe ship on Monday.";
    const after =
      "The plan is ready. It covers the sync scope too.\nWe ship on Monday.\nAsk Maya first.";
    expect(passages(before, after)).toEqual(["It covers the sync scope too.", "Ask Maya first."]);
  });

  it("keeps a passage within one paragraph", () => {
    expect(passages("Intro.", "Intro.\nOne new line.\nAnother new line.")).toEqual([
      "One new line.",
      "Another new line.",
    ]);
  });

  it("marks the new words of a replacement, not the ones kept", () => {
    expect(passages("We ship on Monday, then.", "We ship on Tuesday morning, then.")).toEqual([
      "Tuesday morning",
    ]);
  });

  it("leaves out deletions, whitespace and punctuation-only changes", () => {
    expect(passages("One two three.", "One three.")).toEqual([]);
    expect(passages("One two", "One  two")).toEqual([]);
    expect(passages("One two", "One — two")).toEqual([]);
  });

  it("splits a passage longer than an anchor may quote", () => {
    const long = Array.from({ length: 1200 }, (_, i) => `w${i}`).join(" ");
    const found = passages("Start.", `Start. ${long}`);
    expect(found.length).toBeGreaterThan(1);
    expect(found.every((p) => p.length <= MAX_MARK_QUOTE)).toBe(true);
    expect(found.join(" ")).toBe(long);
  });

  it("keeps the largest passages when there are too many", () => {
    const before = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
    const after = Array.from(
      { length: 50 },
      (_, i) => `line ${i} ${i === 7 ? "a much longer addition here" : "x"}`,
    ).join("\n");
    const found = passages(before, after);
    expect(found).toHaveLength(MAX_EDIT_MARKS);
    expect(found).toContain("a much longer addition here");
  });

  it("falls back to one passage when the texts are too large to diff", () => {
    const before = Array.from({ length: 2500 }, (_, i) => `a${i}`).join(" ");
    const after = Array.from({ length: 2500 }, (_, i) => `b${i}`).join(" ");
    const found = insertedPassages(`Head ${before} tail`, `Head ${after} tail`);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThanOrEqual(MAX_EDIT_MARKS);
  });
});
