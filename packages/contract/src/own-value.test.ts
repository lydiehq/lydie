import { expect, test } from "bun:test";

import { fromBaseObject } from "./database/base.ts";
import { ownValue } from "./own-value.ts";

test("only what was put there is a value", () => {
  const record = JSON.parse('{ "toString": 1, "__proto__": 2, "none": null }') as Record<
    string,
    unknown
  >;
  expect(ownValue(record, "toString")).toBe(1);
  expect(ownValue(record, "__proto__")).toBe(2);
  expect(ownValue(record, "none")).toBeNull();
  for (const name of ["constructor", "valueOf", "missing"])
    expect(ownValue(record, name)).toBeUndefined();
  expect(ownValue(undefined, "constructor")).toBeUndefined();
});

test("a view's file may name a property as what every object has", () => {
  const { definition, warnings } = fromBaseObject(
    { views: [{ type: "table", name: "All", order: ["constructor", "formula.toString"] }] },
    { newId: () => crypto.randomUUID() },
  );
  const found = definition.properties.find(({ key }) => key === "constructor");
  expect(found).toMatchObject({ name: "constructor", type: "text" });
  expect(definition.properties.map(({ key }) => key)).not.toContain("toString");
  expect(warnings.join()).toContain("formula.toString");
});
