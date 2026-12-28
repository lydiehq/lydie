import { expect, test } from "bun:test";

import type { DatabaseProperty } from "../../database/index.ts";
import { cellPress } from "./table.ts";

const property = (type: DatabaseProperty["type"]) =>
  ({ id: "p", name: "p", key: "p", type, config: {} }) as DatabaseProperty;

test("a tap never writes for someone who may only read", () => {
  for (const type of ["text", "title", "checkbox"] as const)
    expect(cellPress(property(type), true)).toBe("open");
  expect(cellPress(property("checkbox"), false)).toBe("toggle");
  expect(cellPress(property("formula"), false)).toBe("open");
});
