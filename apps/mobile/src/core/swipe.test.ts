import { expect, test } from "bun:test";

import { dragTo, restsAt, startsSwipe } from "./swipe";

const room = { left: 76, right: 152 };

test("a scroll that is not quite straight is no swipe", () => {
  expect(startsSwipe(20, 5)).toBe(true);
  expect(startsSwipe(-20, 5)).toBe(true);
  expect(startsSwipe(20, 15)).toBe(false);
  expect(startsSwipe(10, 0)).toBe(false);
});

test("a row follows the finger, and hardly past its buttons", () => {
  expect(dragTo(0, -100, room)).toBe(-100);
  expect(dragTo(-152, 100, room)).toBe(-52);
  expect(dragTo(0, -252, room)).toBeCloseTo(-167);
  // Nothing on that side.
  expect(dragTo(0, -100, { left: 76, right: 0 })).toBeCloseTo(-15);
});

test("let go, it opens or closes", () => {
  expect(restsAt(-100, 0, room)).toBe(-152);
  expect(restsAt(-50, 0, room)).toBe(0);
  expect(restsAt(-40, -0.6, room)).toBe(-152);
  expect(restsAt(-140, 1, room)).toBe(0);
  expect(restsAt(-20, 3, room)).toBe(0);
  expect(restsAt(50, 0, room)).toBe(76);
  expect(restsAt(-15, 0, { left: 76, right: 0 })).toBe(0);
});
