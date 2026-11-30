import { describe, expect, it } from "bun:test";

import { spellCheckerLanguages } from "./spellcheck.ts";

// A slice of Chromium's list (`session.availableSpellCheckerLanguages`).
const available = [
  "af",
  "da",
  "de",
  "de-DE",
  "en-AU",
  "en-CA",
  "en-GB",
  "en-US",
  "es",
  "es-419",
  "es-MX",
  "fr",
  "fr-FR",
  "nb",
  "pt-BR",
  "pt-PT",
  "sv",
];

describe("spellCheckerLanguages", () => {
  it("takes exact matches in the person's order", () => {
    expect(spellCheckerLanguages(["da-DK", "en-GB"], available)).toEqual(["da", "en-GB"]);
    expect(spellCheckerLanguages(["en-US", "fr-FR"], available)).toEqual(["en-US", "fr-FR"]);
  });

  it("falls back to the language, then any region of it", () => {
    expect(spellCheckerLanguages(["de-CH"], available)).toEqual(["de"]);
    expect(spellCheckerLanguages(["en-NZ"], available)).toEqual(["en-AU"]);
    expect(spellCheckerLanguages(["pt"], available)).toEqual(["pt-BR"]);
    expect(spellCheckerLanguages(["es_MX"], available)).toEqual(["es-MX"]);
  });

  it("skips languages without a dictionary, duplicates, and keeps at most three", () => {
    expect(spellCheckerLanguages(["ja-JP", "en-US", "en-US", "zh-Hans-CN"], available)).toEqual([
      "en-US",
    ]);
    expect(spellCheckerLanguages(["en-US", "fr", "de", "sv"], available)).toEqual([
      "en-US",
      "fr",
      "de",
    ]);
    expect(spellCheckerLanguages([], available)).toEqual([]);
  });
});
