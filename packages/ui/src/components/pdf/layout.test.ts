import { describe, expect, test } from "bun:test";

import { pageAt, pageFromFragment, renderScale } from "./layout";

describe("pageAt", () => {
  const tops = [0, 800, 1600, 2400];
  test("is the page across the middle of the viewport", () => {
    expect(pageAt(tops, 0, 600)).toBe(1);
    expect(pageAt(tops, 600, 600)).toBe(2);
    expect(pageAt(tops, 2300, 600)).toBe(4);
  });
  test("is 1 without pages", () => {
    expect(pageAt([], 100, 600)).toBe(1);
  });
});

describe("renderScale", () => {
  test("fills the CSS width at the screen's density", () => {
    expect(renderScale(600, 600, 2)).toBe(2);
    expect(renderScale(600, 300, 1)).toBe(0.5);
  });
  test("is capped, and 1 for nothing to draw", () => {
    expect(renderScale(100, 1000, 3)).toBe(4);
    expect(renderScale(0, 500, 2)).toBe(1);
  });
});

describe("pageFromFragment", () => {
  test("reads #page=N, clamped to the document", () => {
    expect(pageFromFragment("page=3")).toBe(3);
    expect(pageFromFragment("Page=9", 4)).toBe(4);
    expect(pageFromFragment("page=0")).toBe(1);
  });
  test("is null for anything else", () => {
    expect(pageFromFragment(null)).toBeNull();
    expect(pageFromFragment("Intro")).toBeNull();
  });
});
