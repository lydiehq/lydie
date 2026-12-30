import { describe, expect, test } from "bun:test";

import { contracts } from "../contracts.ts";
import { fuzz, growing, readFound, stillBroken } from "./index.ts";

const RUNS = 3;

describe("random play", () => {
  for (const { name: screen } of contracts)
    test(`${screen} keeps to the rules (more of it: bun run screens:fuzz ${screen})`, async () => {
      const { found } = await fuzz({ screens: [screen], runs: RUNS, seed: 7 });
      expect(found.map(({ broke, steps }) => ({ ...broke, steps }))).toEqual([]);
    });

  for (const found of readFound()) {
    const { screen, broke, known } = found;
    const what = `${screen}, ${broke.rule}: ${broke.detail.slice(0, 80)}`;
    test(
      known ? `still so (${known}): ${what}` : `stays fixed: ${what}`,
      async () => {
        const now = await stillBroken(found);
        // Fixed at last: take `known` out of its file.
        expect(now?.rule ?? null).toBe(known ? broke.rule : null);
      },
      120_000,
    );
  }

  test("there is something to replay", () => {
    expect(readFound().length).toBeGreaterThan(10);
  });
});

describe("in a workspace with much more in it", () => {
  for (const screen of ["home", "pageHead", "movePage", "collection", "trash"])
    test(`a step of ${screen} asks the store no more`, async () => {
      expect(await growing(screen, 7, 1)).toEqual([]);
    });
});
