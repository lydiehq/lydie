import { expect, test } from "bun:test";

import { draggedHeight, MAX_PDF_HEIGHT, MIN_PDF_HEIGHT, pdfHeight } from "./pdf-resize.ts";

test("the viewer grows with the bottom edge, in whole pixels, between its bounds", () => {
  expect(draggedHeight(640, 120.4)).toBe(760);
  expect(draggedHeight(640, -200)).toBe(440);
  expect(draggedHeight(640, -900)).toBe(MIN_PDF_HEIGHT);
  expect(draggedHeight(640, 5000)).toBe(MAX_PDF_HEIGHT);
});

test("a height written by hand outside the bounds shows within them", () => {
  expect(pdfHeight("page=2&height=40")).toBe(MIN_PDF_HEIGHT);
  expect(pdfHeight("height=90000")).toBe(MAX_PDF_HEIGHT);
  expect(pdfHeight("page=2")).toBeNull();
});
