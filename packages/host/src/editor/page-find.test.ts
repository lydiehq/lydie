import { expect, test } from "bun:test";

import { parse, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";

import { canStep, FIND_CLOSED, findReducer, findWords } from "./page-find.ts";
import type { FindEvent, FindState } from "./page-find.ts";

const after = (...events: FindEvent[]): FindState => events.reduce(findReducer, FIND_CLOSED);

test("the bar counts what the engine finds, and an answer to an earlier query is not shown", () => {
  const session = new Session({
    ...lydiePreset(schema),
    schema,
    doc: parse("One tree\n\n- a Tree\n- tree tree\n").doc,
    editable: false,
  });
  const type = (query: string): FindEvent => ({ type: "typed", query });
  const told = (report = session.find({ step: 1 }).find!): FindEvent => ({ type: "told", report });

  const early = session.find({ query: "tr" }).find!;
  expect(findWords(after({ type: "open" }, type("tr"), type("tree"), told(early)))).toBe("");

  const first = session.find({ query: "tree" }).find!;
  const open = after({ type: "open" }, type("tree"), told(first));
  expect(findWords(open)).toBe("1 of 4");
  expect(findWords(findReducer(open, told()))).toBe("2 of 4");

  const none = session.find({ query: "stone" }).find!;
  const nothing = after({ type: "open" }, type("stone"), told(none));
  expect(findWords(nothing)).toBe("Not found");
  expect(canStep(nothing)).toBe(false);
});

test("a find ends with the text it was in, and a late answer does not open it again", () => {
  const open = after({ type: "open" }, { type: "typed", query: "a" });
  expect(findReducer(open, { type: "told", report: null })).toEqual(FIND_CLOSED);
  const report = { query: "a", count: 1, current: 0 };
  expect(after({ type: "open" }, { type: "close" }, { type: "told", report })).toBe(FIND_CLOSED);
});
