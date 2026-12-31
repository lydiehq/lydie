import { expect, test } from "bun:test";

import { paths } from "./placement.ts";

const at = (parent: string | null, trashed = false) => ({ parent, order: "a", trashed });

test("a live page under a trashed one goes under its nearest live ancestor", () => {
  const places = new Map([
    ["a", at(null)],
    ["b", at("a", true)],
    ["c", at("b")],
  ]);
  const titles = new Map([
    ["a", "A"],
    ["b", "B"],
    ["c", "C"],
  ]);
  expect(Object.fromEntries(paths(places, titles))).toEqual({ a: "A.md", c: "A/C.md" });
});
