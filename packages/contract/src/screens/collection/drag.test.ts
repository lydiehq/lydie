import { expect, test } from "bun:test";

import type { ViewRow } from "../../database/index.ts";
import { dropMove, withMoved } from "./drag.ts";

const row = (id: string) => ({ id, title: id }) as ViewRow;
const [a, b, c, d] = [row("a"), row("b"), row("c"), row("d")];
const column = (key: string, ...rows: ViewRow[]) => ({
  key,
  cards: rows.map((each) => ({ row: each })),
});
const board = [column("Todo", a, b, c), column("Doing", d), column("Done")];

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
