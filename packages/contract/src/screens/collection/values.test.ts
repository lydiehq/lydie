import { expect, test } from "bun:test";

import type { DatabaseProperty } from "../../database/index.ts";
import { groupWho, personName } from "./values.ts";

const names = new Map([["u1", "Maya"]]);
const of = (type: string) => ({ type }) as DatabaseProperty;

test.each([
  ["createdBy", "u1", "Maya"],
  ["createdBy", "agent:claude-code:s1:u1", "Claude Code"],
  ["updatedBy", "gone", "A former member"],
  ["person", "u1", "Maya"],
  ["person", "Typed Name", "Typed Name"],
  ["relation", "u1", undefined],
  ["createdBy", null, undefined],
])("a group by %s of %j is called %j", (type, key, name) => {
  expect(groupWho(key, of(type), names)).toBe(name);
});

test("an agent is called by its app's name in a cell too", () => {
  expect(personName(names, "agent:my-tool:s1:u1")).toBe("My Tool");
});
