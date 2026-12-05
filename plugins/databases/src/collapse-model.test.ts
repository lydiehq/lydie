import { describe, expect, test } from "bun:test";

import {
  changed,
  COLLAPSE_AT,
  initialCollapse,
  PULL_TO_EXPAND,
  pulled,
  scrolled,
  SETTLE_MS,
  TOP_SETTLE_MS,
} from "./collapse-model.ts";

describe("folding the head", () => {
  test("folds once a view is scrolled down past the threshold", () => {
    let s = initialCollapse(false);
    s = scrolled(s, 0, COLLAPSE_AT - 1, 1000);
    expect(s.collapsed).toBe(false);
    s = scrolled(s, COLLAPSE_AT - 1, COLLAPSE_AT + 4, 1010);
    expect(s.collapsed).toBe(true);
    expect(s.quietUntil).toBe(1010 + SETTLE_MS);
  });

  test("a scroller whose last position is unknown changes nothing (mount, restored scroll)", () => {
    const s = scrolled(initialCollapse(false), undefined, 800, 1000);
    expect(s.collapsed).toBe(false);
  });

  test("horizontal scrolling (scrollTop unchanged) and moves up do not fold", () => {
    let s = initialCollapse(false);
    s = scrolled(s, 300, 300, 1000);
    expect(s.collapsed).toBe(false);
    s = scrolled(s, 300, 200, 1000);
    expect(s.collapsed).toBe(false);
  });

  test("a scroll right after a change is the views' resize, not the person", () => {
    let s = changed(initialCollapse(true), false, 1000);
    s = scrolled(s, 100, 140, 1000 + SETTLE_MS - 1);
    expect(s.collapsed).toBe(false);
    s = scrolled(s, 140, 180, 1000 + SETTLE_MS);
    expect(s.collapsed).toBe(true);
  });

  test("the clamp after folding (scrollTop drops as the box grows) does not unfold", () => {
    let s = scrolled(initialCollapse(false), 0, 40, 1000);
    expect(s.collapsed).toBe(true);
    s = scrolled(s, 40, 0, 1500);
    expect(s.collapsed).toBe(true);
  });
});

describe("unfolding the head", () => {
  const folded = () => ({ ...initialCollapse(true), quietUntil: 0 });

  test("a pull past the top unfolds it; reaching the top alone does not", () => {
    let s = scrolled(folded(), 200, 0, 1000);
    expect(s.collapsed).toBe(true);
    s = pulled(s, PULL_TO_EXPAND / 2, -Infinity, 1000);
    expect(s.collapsed).toBe(true);
    s = pulled(s, PULL_TO_EXPAND / 2, -Infinity, 1010);
    expect(s.collapsed).toBe(false);
    expect(s.pull).toBe(0);
  });

  test("the flick that reached the top does not unfold it, a pull after a rest does", () => {
    // Reached the top at 1000: the wheel's momentum goes on for a moment.
    let s = pulled(folded(), PULL_TO_EXPAND * 3, 1000, 1000);
    s = pulled(s, PULL_TO_EXPAND * 3, 1000, 1000 + TOP_SETTLE_MS - 1);
    expect(s.collapsed).toBe(true);
    expect(s.pull).toBe(0);
    s = pulled(s, PULL_TO_EXPAND, 1000, 1000 + TOP_SETTLE_MS);
    expect(s.collapsed).toBe(false);
  });

  test("upward travel above the top does not count", () => {
    const s = pulled(folded(), PULL_TO_EXPAND * 2, null, 1000);
    expect(s.collapsed).toBe(true);
    expect(s.pull).toBe(0);
  });

  test("a move down in between starts the pull again", () => {
    let s = pulled(folded(), PULL_TO_EXPAND - 1, -Infinity, 1000);
    s = pulled(s, -5, -Infinity, 1001);
    expect(s.pull).toBe(0);
    s = pulled(s, PULL_TO_EXPAND - 1, -Infinity, 1002);
    expect(s.collapsed).toBe(true);
    s = pulled(s, 30, -Infinity, 1003);
    s = scrolled(s, 0, 20, 1004);
    expect(s.pull).toBe(0);
  });

  test("no unfolding while the fold settles", () => {
    let s = changed(initialCollapse(false), true, 1000);
    s = pulled(s, PULL_TO_EXPAND * 3, -Infinity, 1100);
    expect(s.collapsed).toBe(true);
    s = pulled(s, PULL_TO_EXPAND, -Infinity, 1000 + SETTLE_MS);
    expect(s.collapsed).toBe(false);
  });

  test("an unfolded head ignores pulls", () => {
    const s = initialCollapse(false);
    expect(pulled(s, 100, -Infinity, 0)).toBe(s);
  });
});
