import { expect, test } from "bun:test";

import { applyPatches, diff, shared } from "./patch.ts";

const row = (id: string, title = id) => ({ id, title, values: [{ key: "a", text: title }] });
const state = (rows: ReturnType<typeof row>[], more: object = {}) => ({
  body: { kind: "list", rows, message: null as string | null, ...more },
});

test("a row that changes is told by its id, and only what changed in it", () => {
  const before = state([row("a"), row("b")]);
  const after = state([row("a"), { ...row("b"), title: "B" }]);
  expect(diff(before, after)).toEqual([
    { op: "set", path: ["body", "rows", "b", "title"], value: "B" },
  ]);
});

test("rows that come, go and move at once", () => {
  const before = state([row("a"), row("b"), row("c")]);
  const after = state([row("c", "C"), row("d"), row("a")]);
  const patches = diff(before, after);
  expect(patches[0]).toEqual({
    op: "list",
    path: ["body", "rows"],
    ids: ["c", "d", "a"],
    added: [row("d")],
  });
  expect(applyPatches(before, patches)).toEqual(after);
});

test("another case of a union, and a list with nothing in common, are said whole", () => {
  const before = state([row("a")]);
  const board = { body: { kind: "board", columns: [] } };
  expect(diff<object>(before, board)).toEqual([{ op: "set", path: ["body"], value: board.body }]);
  expect(diff(before, state([row("b")]))).toEqual([
    { op: "set", path: ["body", "rows"], value: [row("b")] },
  ]);
});

test("two entries of one id are no keyed list", () => {
  const before = state([row("a"), row("a", "again")]);
  const after = state([row("a"), row("a", "other")]);
  expect(applyPatches(before, diff(before, after))).toEqual(after);
});

test("what says the same stays the same object", () => {
  const before = state([row("a"), row("b")]);
  expect(shared(before, structuredClone(before))).toBe(before);
  const after = shared(before, state([row("b"), row("a", "A")]));
  expect(after.body.rows[0]).toBe(before.body.rows[1]!);
  expect(after.body.rows[1]).toEqual(row("a", "A"));
});

test("a patch for another State is refused", () => {
  expect(() =>
    applyPatches(state([row("a")]), [
      { op: "list", path: ["body", "rows"], ids: ["z"], added: [] },
    ]),
  ).toThrow("names z");
  expect(() => applyPatches({}, [{ op: "set", path: ["body", "x"], value: 1 }])).toThrow("body");
});
