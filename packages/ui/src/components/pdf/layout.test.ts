import { describe, expect, test } from "bun:test";

import { heightFromFragment, pageAt, pageFromFragment, renderScale, withPdfHeight } from "./layout";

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
    expect(pageFromFragment("page=3x")).toBeNull();
  });
  test("reads the page beside a height, in either order", () => {
    expect(pageFromFragment("page=3&height=400")).toBe(3);
    expect(pageFromFragment("height=400&page=5")).toBe(5);
  });
});

describe("heightFromFragment", () => {
  test("reads #height=N alone or beside a page", () => {
    expect(heightFromFragment("height=400")).toBe(400);
    expect(heightFromFragment("page=3&height=400")).toBe(400);
    expect(heightFromFragment("Height = 250")).toBe(250);
  });
  test("is null without a height in pixels", () => {
    expect(heightFromFragment(null)).toBeNull();
    expect(heightFromFragment("page=3")).toBeNull();
    expect(heightFromFragment("height=0")).toBeNull();
    expect(heightFromFragment("height=40em")).toBeNull();
  });
});

describe("withPdfHeight", () => {
  test("adds a height after the page, as Obsidian joins them", () => {
    expect(withPdfHeight(null, 400)).toBe("height=400");
    expect(withPdfHeight("page=3", 400.4)).toBe("page=3&height=400");
  });
  test("replaces a height where it stands", () => {
    expect(withPdfHeight("height=400&page=3", 520)).toBe("height=520&page=3");
    expect(withPdfHeight("page=3&height=400", 520)).toBe("page=3&height=520");
  });
  test("removing it leaves the rest as it was written", () => {
    expect(withPdfHeight("height=400", null)).toBeNull();
    expect(withPdfHeight("page=3&height=400", null)).toBe("page=3");
    expect(withPdfHeight("page=3", null)).toBe("page=3");
    expect(withPdfHeight(null, null)).toBeNull();
  });
});
