import { expect, test } from "bun:test";

import { dragTo, restsAt, startsSwipe, throwsAway, toastAt, wayOf } from "./swipe";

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

test("a toast is thrown down or to a side, by distance or by speed, and never up", () => {
  expect([wayOf(3, 4), wayOf(-10, 4), wayOf(4, 10)]).toEqual([null, "x", "y"]);
  expect(throwsAway("y", 50, 0)).toBe(1);
  expect(throwsAway("y", 12, 0.5)).toBe(1);
  expect(throwsAway("y", 12, 0.05)).toBeNull();
  expect(throwsAway("y", -80, -1)).toBeNull();
  expect(throwsAway("x", -50, 0)).toBe(-1);
  expect(throwsAway("x", -12, -0.5)).toBe(-1);
  // Far out, but on its way back.
  expect(throwsAway("x", 60, -0.5)).toBeNull();
  expect(toastAt("y", -100)).toBeGreaterThan(-20);
  expect(toastAt("y", 100)).toBe(100);
});
