import { expect, test } from "bun:test";

import { draggedWidth, MIN_IMAGE_WIDTH } from "./image-resize.ts";

test("a centred image grows on both sides: twice the drag, in whole pixels", () => {
  expect(draggedWidth(300, 20.2, 700, "right")).toBe(340);
  expect(draggedWidth(300, -60, 700, "right")).toBe(180);
  expect(draggedWidth(300, -20, 700, "left")).toBe(340);
  expect(draggedWidth(300, 60, 700, "left")).toBe(180);
});

test("an image is never narrower than the grips can be found on, nor wider than its room", () => {
  expect(draggedWidth(300, -900, 700, "right")).toBe(MIN_IMAGE_WIDTH);
  expect(draggedWidth(300, 900, 700, "right")).toBe(700);
  expect(draggedWidth(300, -900, 700, "left")).toBe(700);
  expect(draggedWidth(300, 900, 0, "right")).toBe(MIN_IMAGE_WIDTH);
});
