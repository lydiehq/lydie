import { describe, expect, test } from "bun:test";

import { affected, commands } from "./test-affected";

const all = [
  { name: "@lydie/contract", dir: "packages/contract", deps: [] },
  { name: "@lydie/store", dir: "packages/store", deps: ["@lydie/contract"] },
  { name: "@lydie/plugin-api", dir: "packages/plugin-api", deps: ["@lydie/store"] },
  { name: "@lydie/plugin-home", dir: "plugins/home", deps: ["@lydie/plugin-api"] },
  { name: "@lydie/markdown", dir: "packages/markdown", deps: [] },
];

describe("affected", () => {
  test.each<[string, string[], string[] | "all"]>([
    [
      "reaches dependents of dependents",
      ["packages/store/src/a.ts"],
      ["@lydie/plugin-api", "@lydie/plugin-home", "@lydie/store"],
    ],
    ["a leaf only itself", ["plugins/home/src/Home.tsx"], ["@lydie/plugin-home"]],
    ["anything outside a package, everything", ["bun.lock", "plugins/home/src/Home.tsx"], "all"],
    ["docs, nothing", ["packages/store/AGENTS.md", "docs/plan.md"], []],
  ])("%s", (_, changed, expected) => {
    expect(affected(changed, all)).toEqual(expected);
  });
});

test("a selection of packages also runs the tests in scripts/, which read every package", () => {
  expect(commands(["@lydie/store"])).toEqual([
    ["bun", "test", "--timeout", "30000", "./scripts"],
    ["bun", "run", "--filter=@lydie/store", "test"],
  ]);
  expect(commands("all")).toEqual([["bun", "run", "test"]]);
});
