import { expect, test } from "bun:test";

import type { Level } from "./kinds.ts";
import { foldThreads } from "./log.ts";
import type { LogOp, LogRecord } from "./log.ts";

const utf8 = new TextEncoder();

function record(
  seq: number,
  [author, level]: [string, Level],
  op: LogOp,
  id: string,
  target: string,
  text = "",
): LogRecord {
  return { seq, author, level, time: seq * 1000, op, id, target, payload: utf8.encode(text) };
}

const ann: [string, Level] = ["ann", "comment"];
const ben: [string, Level] = ["ben", "comment"];
const ed: [string, Level] = ["ed", "edit"];

const shown = (records: LogRecord[]) =>
  foldThreads(records).map((t) => [
    t.id,
    t.resolved?.by ?? null,
    ...t.comments.map((c) => `${c.author}: ${new TextDecoder().decode(c.payload)}`),
  ]);

test("records that break a rule change nothing, whatever a relay let through", () => {
  const records = [
    record(1, ann, "create", "c1", "t1", "first"),
    record(2, ben, "create", "c2", "t1", "second"),
    record(3, ben, "edit", "e1", "c1", "ben rewrites ann"),
    record(4, ed, "edit", "e2", "c1", "so does an editor"),
    record(5, ben, "delete", "d1", "c1"),
    record(6, ann, "edit", "e3", "c1", "first, edited"),
    record(7, ["vera", "view"], "create", "c3", "t1", "a viewer"),
    record(8, ben, "create", "c1", "t2", "an id used twice"),
    record(9, ann, "edit", "e4", "missing", "no such comment"),
  ];
  expect(shown(records)).toEqual([["t1", null, "ann: first, edited", "ben: second"]]);
  expect(shown(records.toReversed())).toEqual(shown(records));
});

test("an author or an editor deletes a comment, and an edit after that does not bring it back", () => {
  const records = [
    record(1, ann, "create", "c1", "t1", "one"),
    record(2, ben, "create", "c2", "t1", "two"),
    record(3, ben, "create", "c3", "t2", "alone"),
    record(4, ann, "resolve", "r1", "t1"),
    record(5, ann, "delete", "d1", "c1"),
    record(6, ann, "edit", "e1", "c1", "late"),
    record(7, ed, "delete", "d2", "c3"),
  ];
  expect(shown(records)).toEqual([["t1", "ann", "ben: two"]]);
  expect(shown([...records, record(8, ben, "reopen", "r2", "t1")])).toEqual([
    ["t1", null, "ben: two"],
  ]);
});
