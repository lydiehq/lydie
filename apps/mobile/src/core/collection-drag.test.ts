import { expect, test } from "bun:test";

import type { ViewRow } from "@lydie/contract";

import { cardAt, dropMove, dropPlace, withMoved } from "./collection-drag";
import type { BoardColumn } from "./collection-drag";
import { edgePull, touchIs } from "./hold-drag";

const row = (id: string) => ({ id, title: id }) as ViewRow;
const [a, b, c, d] = [row("a"), row("b"), row("c"), row("d")];
// Cards of 40 with 10 between, under a header of 44.
const column = (key: string, ...rows: ViewRow[]): BoardColumn => ({
  key,
  cards: rows.map((each, i) => ({ row: each, y: 44 + i * 50, height: 40 })),
});
const board = [column("Todo", a, b, c), column("Doing", d), column("Done")];
const STEP = 300;
const place = (x: number, y: number, id: string) => dropPlace(board, STEP, 10, { x, y, id });

test("a finger scrolls at once, takes the card after a hold, and still it waits for the menu", () => {
  expect(touchIs(80, 0, 12)).toBe("scroll");
  expect(touchIs(200, 3, 3)).toBe("waiting");
  expect(touchIs(300, 1, 1)).toBe("waiting");
  expect(touchIs(300, 0, 4)).toBe("drag");
});

test("the card under a finger, and none beside the cards", () => {
  expect(cardAt(board, STEP, 10, 100)).toMatchObject({ index: 0, key: "Todo", card: { row: b } });
  expect(cardAt(board, STEP, 310, 60)?.card.row).toBe(d);
  expect(cardAt(board, STEP, 10, 88)).toBeNull();
  expect(cardAt(board, STEP, 700, 60)).toBeNull();
});

test("a drop lands before the first card whose middle is below it, the dragged one aside", () => {
  expect(place(10, 0, "d")).toEqual({ index: 0, at: 0, line: 39 });
  expect(place(10, 70, "d")).toEqual({ index: 0, at: 1, line: 89 });
  expect(place(10, 900, "d")).toEqual({ index: 0, at: 3, line: 189 });
  // Among b and c only.
  expect(place(10, 130, "a")).toMatchObject({ index: 0, at: 1 });
  expect(place(700, 60, "a")).toEqual({ index: 2, at: 0, line: null });
  // Past the last column is the last column.
  expect(place(5000, 60, "a")?.index).toBe(2);
});

test("a drop writes the group when it is another, and the place when the view has no sorts", () => {
  const from = (moving: ViewRow, index: number, at: number, manual: boolean) =>
    dropMove(board, { row: moving, from: moving === d ? "Doing" : "Todo" }, { index, at }, manual);
  expect(from(a, 1, 0, true)).toEqual({ row: a, group: "Doing", from: "Todo", beforeId: "d" });
  expect(from(a, 1, 1, true)).toEqual({ row: a, group: "Doing", from: "Todo", afterId: "d" });
  expect(from(a, 1, 0, false)).toEqual({ row: a, group: "Doing", from: "Todo" });
  expect(from(a, 2, 0, true)).toEqual({ row: a, group: "Done", from: "Todo" });
  expect(from(a, 0, 1, true)).toEqual({ row: a, beforeId: "c" });
  expect(from(a, 0, 2, true)).toEqual({ row: a, afterId: "c" });
  // Where it was, and within a sorted column.
  expect(from(b, 0, 1, true)).toBeNull();
  expect(from(a, 0, 2, false)).toBeNull();
});

test("a dropped card is painted in its new place until the view has it there", () => {
  const moved = [{ row: a, from: "Todo", to: "Doing", beforeId: "d" }];
  const ids = (key: string, rows: ViewRow[]) => withMoved(rows, key, moved).map((r) => r.id);
  expect(ids("Todo", [a, b, c])).toEqual(["b", "c"]);
  expect(ids("Doing", [d])).toEqual(["a", "d"]);
  // The view has it by now, and the one it was put before has gone.
  expect(ids("Doing", [a])).toEqual(["a"]);
  // A page in several groups stays in the others.
  expect(ids("Done", [a])).toEqual(["a"]);
});

test("only the edges pull, harder further out", () => {
  expect([0, 25, 50, 200, 375, 420].map((x) => edgePull(x, 400, 50))).toEqual([
    -1, -0.5, 0, 0, 0.5, 1,
  ]);
});
