import { describe, expect, it } from "bun:test";

import { DecorationSet } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { applyReveal, changedBlocks, revealPosition, wordRanges } from "./reveal.ts";
import type { RevealRun } from "./reveal.ts";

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

describe("changedBlocks", () => {
  // A document as its top-level blocks' texts: each block is its text plus two positions.
  const doc = (...blocks: string[]) => {
    const children = blocks.map((text) => ({
      text,
      nodeSize: text.length + 2,
      eq: (other: { text: string }) => other.text === text,
    }));
    return {
      childCount: children.length,
      child: (index: number) => children[index]!,
      content: { size: children.reduce((size, child) => size + child.nodeSize, 0) },
    } as unknown as ProseMirrorNode;
  };

  it("is the blocks between what stayed the same at the start and at the end", () => {
    const before = doc("Day 1", "walk", "Day 2", "old", "Day 3");
    const after = doc("Day 1", "walk", "Day 2", "new and longer", "more", "Day 3");
    // "Day 1", "walk", "Day 2" are 7 + 6 + 7 positions.
    expect(changedBlocks(before, after)).toEqual({
      old: { from: 20, to: 25 },
      new: { from: 20, to: 42 },
    });
  });

  it("is an empty stretch of the old page for something added", () => {
    expect(changedBlocks(doc("a", "b"), doc("a", "b", "c"))).toEqual({
      old: { from: 6, to: 6 },
      new: { from: 6, to: 9 },
    });
  });

  it("is nothing when nothing changed, and handles repeated blocks", () => {
    expect(changedBlocks(doc("a", "b"), doc("a", "b"))).toBeNull();
    expect(changedBlocks(doc("a", "a"), doc("a", "a", "a"))).toEqual({
      old: { from: 6, to: 6 },
      new: { from: 6, to: 9 },
    });
  });
});

describe("reveal runs", () => {
  it("a stop ends only the run it names", () => {
    const run = (startedAt: number): RevealRun => ({
      startedAt,
      stepMs: 10,
      totalMs: 100,
      ends: [],
    });
    const first = run(1);
    const second = run(2);
    const set = DecorationSet.empty;
    const showing = applyReveal({ run: null, set }, { start: second, set })!;
    expect(applyReveal(showing, { stop: first })).toBe(showing);
    expect(applyReveal(showing, { stop: second })?.run).toBeNull();
  });
});
