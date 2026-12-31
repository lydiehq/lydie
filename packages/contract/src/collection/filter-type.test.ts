import { describe, expect, test } from "bun:test";

import { FORMULA_FUNCTIONS } from "../database/index.ts";
import type { DatabaseProperty, PropertyType } from "../database/index.ts";
import { filterOps } from "./filter-model.ts";
import { filterType } from "./filter-type.ts";

type Typed = Pick<DatabaseProperty, "id" | "type" | "key" | "config">;
const prop = (id: string, type: PropertyType, config: DatabaseProperty["config"] = {}): Typed => ({
  id,
  type,
  key: id,
  config,
});
const formula = (id: string, expression: string) => prop(id, "formula", { expression });
const rollup = (id: string, fn: string, target = "t") =>
  prop(id, "rollup", {
    rollup: { relationPropertyId: "Tasks", targetPropertyId: target, function: fn as "sum" },
  });
const stored = [
  prop("Price", "number"),
  prop("tags", "multiSelect"),
  prop("Due", "date"),
  prop("Tasks", "relation"),
];

const kindOf = (result: unknown) =>
  Array.isArray(result)
    ? "list"
    : typeof result === "number"
      ? "number"
      : typeof result === "boolean"
        ? "checkbox"
        : /^\d{4}-\d{2}-\d{2}(T.*Z)?$/.test(String(result))
          ? "date"
          : "text";

describe("what a computed property is filtered as", () => {
  test("a formula by what its functions give, where that is the same on every page", () => {
    const wrong = FORMULA_FUNCTIONS.flatMap(({ example, result }) => {
      const type = filterType(formula("F", example), { properties: stored });
      return type === "formula" || result === null || type === kindOf(result)
        ? []
        : [[example, type, result]];
    });
    // Text that reads as a date is text.
    expect(wrong.filter(([example]) => !/format|toString/.test(String(example)))).toEqual([]);
  });

  test.each([
    ["Price > 10 && !tags.isEmpty()", "checkbox"],
    ["Price * 2 + 1", "number"],
    ['Price + " kr"', "text"],
    ['Due + "1M"', "date"],
    ["Due - today()", "number"],
    ["if(Price, Due, null)", "date"],
    ['if(Price, 1, "none")', "formula"],
    ["formula.Late", "checkbox"],
    ["formula.Loop", "formula"],
    ["Missing", "formula"],
    ["not valid (", "formula"],
  ] as const)("%s", (expression, expected) => {
    const properties = [...stored, formula("Late", "Due < today()"), formula("Loop", "formula.F")];
    const F = formula("F", expression);
    expect(filterType(F, { properties: [...properties, F] })).toBe(expected);
  });

  test("a rollup by its function, and by its target where the related collection is known", () => {
    const target = (type: PropertyType) => ({
      properties: stored,
      target: () => ({ property: prop("t", type), lookup: { properties: [] } }),
    });
    expect(filterType(rollup("R", "percentChecked"), { properties: stored })).toBe("number");
    expect(filterType(rollup("R", "showUnique"), { properties: stored })).toBe("list");
    expect(filterType(rollup("R", "latest"), { properties: stored })).toBe("rollup");
    expect(filterType(rollup("R", "latest"), target("createdTime"))).toBe("date");
    expect(filterType(rollup("R", "latest"), target("select"))).toBe("text");
    expect(filterType(rollup("R", "max"), target("number"))).toBe("number");
  });

  test("files are only there or not", () => {
    expect(filterOps("files")).toEqual(["isEmpty", "isNotEmpty"]);
    expect(filterOps("button")).toEqual([]);
  });
});
