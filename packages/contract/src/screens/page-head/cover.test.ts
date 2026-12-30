import { expect, test } from "bun:test";

import { coverOf } from "./cover.ts";

test("every form the web writes is read", () => {
  const read = (cover: unknown, position?: unknown, hosted = false) =>
    coverOf({ cover, "cover-position": position }, hosted);
  for (const nothing of [undefined, 5, " "]) expect(read(nothing)).toBeNull();
  expect(read(" Blue ", undefined, true)).toEqual({ kind: "fill", fill: "blue" });
  expect(read("#E8D5C4")).toEqual({ kind: "fill", fill: "#e8d5c4" });
  expect(read("gradient:dusk", undefined, true)).toEqual({ kind: "fill", fill: "gradient:dusk" });
  expect(read("Banner.png")).toEqual({ kind: "image", image: "Banner.png", position: 50 });
  expect(read("https://example.com/A.jpg", "130")).toMatchObject({ position: 100 });
  expect(read("constructor", "x")).toEqual({ kind: "image", image: "constructor", position: 50 });
  expect(read("Banner.png", 35, true)).toBeNull();
});
