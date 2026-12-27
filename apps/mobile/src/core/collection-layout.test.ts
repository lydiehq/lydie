import { expect, test } from "bun:test";

import type { ListItem } from "./collection";
import { cardsOnScreen, columnAt, itemsOnScreen, listOffsets } from "./collection-layout";

const group: ListItem = {
  kind: "group",
  group: { key: "a", subKey: null, count: 2, start: 0 },
  collapsed: false,
};
const row = (position: number): ListItem => ({ kind: "row", position, group: "a" });

test("what is on screen follows from the scroll offset", () => {
  const offsets = listOffsets([group, row(0), row(1), row(2)], { row: 50, group: 30 });
  expect(offsets).toEqual([0, 30, 80, 130, 180]);
  expect(itemsOnScreen(offsets, 0, 60)).toEqual({ start: 0, end: 2 });
  // The second row, half gone, and the last.
  expect(itemsOnScreen(offsets, 100, 500)).toEqual({ start: 2, end: 4 });
  // Below the end (the list bounces), and still under the page's head.
  expect(itemsOnScreen(offsets, 400, 60)).toEqual({ start: 3, end: 4 });
  expect(itemsOnScreen(offsets, -40, 60)).toEqual({ start: 0, end: 1 });
  expect(itemsOnScreen(offsets, -90, 60)).toEqual({ start: 0, end: 0 });
  expect(itemsOnScreen([0], 0, 60)).toEqual({ start: 0, end: 0 });
});

test("the columns of a board that are read reach the one a swipe ends on", () => {
  expect([0, 20, 160, 322, 600].map((x) => columnAt(x, 322))).toEqual([0, 0, 1, 1, 2]);
});

test("the cards on screen are those measured there, also when half of one is", () => {
  const places = new Map([
    ["a", { y: 44, height: 60 }],
    ["b", { y: 112, height: 100 }],
    ["c", { y: 220, height: 60 }],
    ["gone", { y: 44, height: 60 }],
  ]);
  expect(cardsOnScreen(["a", "b", "c", "new"], places, 110, 105)).toEqual(["b"]);
  expect(cardsOnScreen(["a", "b", "c", "new"], places, 100, 130)).toEqual(["a", "b", "c"]);
  // The board is still below the screen.
  expect(cardsOnScreen(["a", "b"], places, -900, 844)).toEqual([]);
});
