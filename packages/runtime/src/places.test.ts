import { expect, test } from "bun:test";

import { GIVEN, markIn, markOf, noted, placesIn, rowsOf } from "./places.ts";
import type { Table, Written } from "./places.ts";

const steps = [{ input: { updates: [{ rowId: "a" }, { rowId: "b" }, { rowId: "c" }] } }];
type Write = [Table, string, string, unknown];

function kept(writes: Write[], given: string[] = []) {
  const written: Written = new Map();
  for (const write of writes) noted(written, ...write);
  const places = placesIn(written, steps, (_, id) => given.includes(id));
  // As it comes back from the journal.
  const read = JSON.parse(JSON.stringify(places)) as typeof places;
  const mark = (table: Table, id: string, field: string) =>
    markIn(read, rowsOf(steps), table, id, field);
  return { places, mark };
}

test("a value that every row was given is written down once", () => {
  const { places, mark } = kept(["a", "b", "c"].map((id): Write => ["cells", id, "Due", 7]));
  expect(places).toEqual({ cells: { Due: markOf(7) } });
  expect(mark("cells", "b", "Due")).toBe(markOf(7));
  expect(mark("cells", "d", "Due")).toBeUndefined();
  expect(mark("cells", "b", "Status")).toBeUndefined();
  expect(mark("documents", "b", "Due")).toBeUndefined();
});

test("a row that was not written is told from its neighbours", () => {
  const { mark } = kept([
    ["cells", "a", "Due", 1],
    ["cells", "c", "Due", 1],
  ]);
  expect([..."abc"].map((id) => mark("cells", id, "Due"))).toEqual([
    markOf(1),
    undefined,
    markOf(1),
  ]);
});

test("each row has its own value, also one the inverse does not name", () => {
  const writes = [..."abcz"].map((id, i): Write => ["cells", id, "Due", i]);
  const { mark } = kept(writes);
  for (const [table, id, field, value] of writes)
    expect(mark(table, id, field)).toBe(markOf(value));
});

test("a number given out is known as one, and only a number", () => {
  const { mark } = kept(
    [
      ["cells", "a", "ID", 4],
      ["cells", "b", "ID", "four"],
      ["cells", "c", "ID", 4],
    ],
    ["a", "b"],
  );
  expect([..."abc"].map((id) => mark("cells", id, "ID"))).toEqual([
    GIVEN,
    markOf("four"),
    markOf(4),
  ]);
});

test("a long name takes no more room than a short one", () => {
  const long = (end: string) => `What the client said about the budget ${end}`;
  const { places, mark } = kept([
    ["cells", "a", long("1"), 1],
    ["cells", "z", long("2"), 2],
  ]);
  expect(JSON.stringify(places)).not.toContain("client");
  expect(mark("cells", "a", long("1"))).toBe(markOf(1));
  expect(mark("cells", "z", long("2"))).toBe(markOf(2));
  expect(mark("cells", "a", long("2"))).toBeUndefined();
});

test("a property may be called as what every object has", () => {
  const { mark } = kept([["cells", "a", "__proto__", 1]]);
  expect(mark("cells", "a", "__proto__")).toBe(markOf(1));
  expect(mark("cells", "a", "constructor")).toBeUndefined();
});

test("a name may hold what the notes are written with", () => {
  const names = [
    "",
    " ",
    "a b",
    "a|b",
    "whole",
    "there",
    "title",
    "a Due",
    "b",
    "a number ",
    "toString",
  ];
  const { mark } = kept(names.map((name, i): Write => ["cells", "a", name, i]));
  expect(names.map((name) => mark("cells", "a", name))).toEqual(names.map((_, i) => markOf(i)));
  for (const id of ["b", "z"])
    for (const name of names) expect(mark("cells", id, name)).toBeUndefined();
  expect(mark("cells", "a", "valueOf")).toBeUndefined();
});

test("marks are as long, whatever they are of", () => {
  for (const value of [null, "", 0, "x".repeat(5000), { a: [1] }, GIVEN])
    expect(markOf(value)).toMatch(/^[\w-]{9}$/);
  expect(markOf({ a: 1, b: null })).toBe(markOf({ a: 1 }));
  expect(markOf({ a: 1, b: 2 })).toBe(markOf({ b: 2, a: 1 }));
});
