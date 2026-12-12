import { expect, test } from "bun:test";

import { draggedWidth, MIN_IMAGE_WIDTH } from "./image-resize.ts";

test("a drag adds its distance to the width, in whole pixels", () => {
  expect(draggedWidth(300, 40.4, 700)).toBe(340);
  expect(draggedWidth(300, -120, 700)).toBe(180);
});

test("an image is never narrower than the grip can be found on, nor wider than its room", () => {
  expect(draggedWidth(300, -900, 700)).toBe(MIN_IMAGE_WIDTH);
  expect(draggedWidth(300, 900, 700)).toBe(700);
  expect(draggedWidth(300, 900, 0)).toBe(MIN_IMAGE_WIDTH);
});
