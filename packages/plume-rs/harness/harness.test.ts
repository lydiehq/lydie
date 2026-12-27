import { expect, test } from "bun:test";

import { readCases } from "./cases";
import { jsEngine, prosemirror, runCase } from "./engine";

test("ProseMirror still answers the kept cases as it did", () => {
  const cases = readCases();
  expect(cases.length).toBeGreaterThan(200);
  const reference = jsEngine("prosemirror", prosemirror);
  for (const { name, case: kept } of cases) {
    const answer = runCase(reference, JSON.stringify(kept.schema), JSON.stringify(kept.input));
    expect({ name, answer: JSON.parse(answer) }).toEqual({ name, answer: kept.expected } as never);
  }
  console.log(`${cases.length} kept cases`);
});
