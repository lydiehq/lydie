import { expect, test } from "bun:test";

import { draggedWidth, MIN_IMAGE_WIDTH } from "./image-resize.ts";

test("a centred image grows on both sides: twice the drag, in whole pixels", () => {
  expect(draggedWidth(300, 20.2, 700, "right", true)).toBe(340);
  expect(draggedWidth(300, -60, 700, "right", true)).toBe(180);
  expect(draggedWidth(300, -20, 700, "left", true)).toBe(340);
  expect(draggedWidth(300, 60, 700, "left", true)).toBe(180);
});

test("an image on the left or right grows by the drag alone, its other edge held still", () => {
  expect(draggedWidth(300, 20.2, 700, "right", false)).toBe(320);
  expect(draggedWidth(300, -60, 700, "right", false)).toBe(240);
  expect(draggedWidth(300, -20, 700, "left", false)).toBe(320);
  expect(draggedWidth(300, 60, 700, "left", false)).toBe(240);
});

test("an image is never narrower than the grips can be found on, nor wider than its room", () => {
  expect(draggedWidth(300, -900, 700, "right", true)).toBe(MIN_IMAGE_WIDTH);
  expect(draggedWidth(300, 900, 700, "right", false)).toBe(700);
  expect(draggedWidth(300, -900, 700, "left", true)).toBe(700);
  expect(draggedWidth(300, 900, 0, "right", false)).toBe(MIN_IMAGE_WIDTH);
});
