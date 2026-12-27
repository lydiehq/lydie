import { describe, expect, test } from "bun:test";

import {
  definitionCase,
  matchesOf,
  nativeMatches,
  nativeProblems,
  patterns,
  problemsOf,
  textsFor,
} from "./definitions";
import { intentCase } from "./generate-intents";
import { jsPlume, nativePlume, runPair } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { loadPlume } from "./plume";
import { readPlumeCases } from "./plume-cases";
import { mixSeed, Random } from "./random";

describe("the native engine", async () => {
  const native = nativeEngine(requireLibrary());
  const plume = await loadPlume();
  const reference = jsPlume("plume", plume);

  test("answers the kept cases as Plume does", () => {
    const own = nativePlume(native);
    const cases = readPlumeCases();
    expect(cases.length).toBeGreaterThan(0);
    for (const { name, case: kept } of cases)
      expect({ name, difference: runPair(reference, own, kept).difference }).toEqual({
        name,
        difference: null,
      });
  });

  test("answers new cases as Plume does", () => {
    const own = nativePlume(native);
    for (let i = 0; i < 1000; i++) {
      const seed = mixSeed(2025, i);
      const { difference } = runPair(reference, own, intentCase(seed));
      if (difference) expect({ seed, difference }).toEqual({ seed, difference: null } as never);
    }
  });

  test("finds the same problems in definitions", () => {
    for (let i = 0; i < 500; i++) {
      const text = definitionCase(mixSeed(2025, i));
      expect(nativeProblems(native, text)).toEqual(problemsOf(plume, text));
    }
  });

  test("matches every pattern of the definitions as JavaScript does", () => {
    const random = new Random(2025);
    for (const pattern of patterns()) {
      const texts = textsFor(random, pattern, 300);
      expect({ pattern, matches: nativeMatches(native, pattern, texts) }).toEqual({
        pattern,
        matches: matchesOf(pattern, texts),
      });
    }
  });
});
