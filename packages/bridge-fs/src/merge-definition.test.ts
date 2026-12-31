import { expect, test } from "bun:test";

import type { DefinitionInput } from "@lydie/contract";

import { mergeDefinitions } from "./merge-definition.ts";

const definition = (
  properties: [id: string, name: string][],
  views: [id: string, config: Record<string, unknown>][] = [],
) =>
  ({
    config: { filter: null, templateIds: [], extra: {} },
    properties: properties.map(([id, name]) => ({ id, name, type: "text", key: name, config: {} })),
    views: views.map(([id, config]) => ({ id, name: id, type: "table", config })),
  }) as unknown as DefinitionInput;

const names = (d: DefinitionInput) => d.properties.map((p) => p.name);

test("what one side deleted is gone, unless the other side changed it", () => {
  const base = definition([
    ["a", "A"],
    ["b", "B"],
    ["c", "C"],
  ]);
  const ours = definition([
    ["b", "B renamed"],
    ["c", "C"],
  ]);
  const theirs = definition([["a", "A"]]);
  expect(names(mergeDefinitions(base, ours, theirs))).toEqual(["B renamed"]);
});

test("an order changed on one side and an addition on the other both stay", () => {
  const base = definition([
    ["a", "A"],
    ["b", "B"],
  ]);
  const ours = definition([
    ["a", "A"],
    ["new", "New"],
    ["b", "B"],
  ]);
  const theirs = definition([
    ["b", "B"],
    ["a", "A"],
  ]);
  expect(names(mergeDefinitions(base, ours, theirs))).toEqual(["B", "A", "New"]);
});

test("a property both sides added under one name is one property, also in the views", () => {
  const sorted = (propertyId: string) => ({ sorts: [{ propertyId, direction: "asc" }] });
  const base = definition([["a", "A"]], [["view", { sorts: [] }]]);
  const ours = definition(
    [
      ["a", "A"],
      ["mine", "Due"],
    ],
    [["view", { sorts: [] }]],
  );
  const theirs = definition(
    [
      ["a", "A"],
      ["yours", "Due"],
    ],
    [["view", sorted("yours")]],
  );
  const merged = mergeDefinitions(base, ours, theirs);
  expect(merged.properties.map((p) => p.id)).toEqual(["a", "mine"]);
  expect(merged.views[0]!.config).toMatchObject(sorted("mine"));
});

test("two changed filters are not mixed: the file's stays", () => {
  const filter = (op: string, value: string) => ({
    filter: { type: "condition", propertyId: "a", op, value },
  });
  const merged = mergeDefinitions(
    definition([["a", "A"]], [["view", filter("eq", "x")]]),
    definition([["a", "A"]], [["view", filter("neq", "x")]]),
    definition([["a", "A"]], [["view", filter("eq", "y")]]),
  );
  expect(merged.views[0]!.config).toMatchObject(filter("eq", "y"));
});
