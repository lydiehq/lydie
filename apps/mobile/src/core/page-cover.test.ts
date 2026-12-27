import { expect, test } from "bun:test";

import { COVER_COLORS, COVER_GRADIENTS, coverOf } from "@lydie/contract/screens";

import { buildPageCovers } from "../../scripts/build-page-covers";
import { drawnCover, placeCover } from "./page-cover";
import fills from "./page-cover-fills.json";

test("the covers' colours are the web's as they are now", async () => {
  const hint = "run `bun run build:covers` in apps/mobile";
  expect(await buildPageCovers(), hint).toEqual(fills);
  expect(COVER_COLORS).toEqual(Object.keys(fills.colors));
  expect(COVER_GRADIENTS).toEqual(Object.keys(fills.gradients));
  // By another implementation: Tailwind's own hex for orange-500, and a gray.
  expect(fills.colors).toMatchObject({ orange: "#ff6900", gray: "#737373" });
});

test("every form the web writes is read", () => {
  const read = (image: unknown, position?: unknown, hosted = false) => {
    const cover = coverOf({ cover: image, "cover-position": position }, hosted);
    return cover && drawnCover(cover);
  };
  for (const nothing of [undefined, 5, " "]) expect(read(nothing)).toBeNull();
  expect(read(" Blue ", undefined, true)).toEqual({ kind: "fill", color: fills.colors.blue });
  expect(read("#E8D5C4")).toEqual({ kind: "fill", color: "#e8d5c4" });
  expect(read("gradient:dusk", undefined, true)).toEqual({
    kind: "fill",
    color: fills.gradients.dusk.color,
    gradient: fills.gradients.dusk.image,
  });
  expect(read("Banner.png")).toEqual({ kind: "image", src: "Banner.png", position: 50 });
  expect(read("https://example.com/A.jpg", "130")).toMatchObject({ position: 100 });
  expect(read("constructor", "x")).toEqual({ kind: "image", src: "constructor", position: 50 });
  expect(read("Banner.png", 35, true)).toBeNull();
});

test("a cover fills its box around its focus", () => {
  const box = { width: 400, height: 160 };
  expect(placeCover({ width: 800, height: 1000 }, box, 25)).toEqual({
    width: 400,
    height: 500,
    left: 0,
    top: -85,
  });
  expect(placeCover({ width: 1600, height: 320 }, box, 25)).toEqual({
    width: 800,
    height: 160,
    left: -200,
    top: 0,
  });
});
