import { describe, expect, test } from "bun:test";

import dottedI from "../../plume/src/html/cases/dropped-element-after-dotted-i.json";
import inherited from "../../plume/src/html/cases/entity-named-as-an-object-property.json";
import {
  definitionCase,
  matchesOf,
  nativeMatches,
  nativeProblems,
  patterns,
  problemsOf,
  textsFor,
} from "./definitions";
import { sharedPlume } from "./gate-shared";
import { intentCase } from "./generate-intents";
import { compareHTML, htmlCase, jsHTML, nativeHTML } from "./html";
import { nativePlume, runPair } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { readPlumeCases } from "./plume-cases";
import { mixSeed, Random } from "./random";

describe("the native engine", async () => {
  const native = nativeEngine(requireLibrary());
  const reference = await sharedPlume("plume");
  const { plume } = reference;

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

  test("reads and writes HTML as Plume does", () => {
    const [own, other] = [jsHTML(plume), nativeHTML(native)];
    for (let i = 0; i < 1000; i++)
      expect(compareHTML(own, other, htmlCase(mixSeed(2026, i)))).toBeNull();
  });

  test("keeps what is after a dropped element behind letters longer in lower case", () => {
    const { cases } = dottedI;
    const read = nativeHTML(native)(
      "lydie",
      cases.map(({ html }) => html),
    );
    const lines = read.map((each) => {
      const [{ content }] = each as [{ content: { content: { text: string }[] }[] }];
      return content.map((line) => line.content[0]!.text);
    });
    expect(lines).toEqual(cases.map(({ paragraphs }) => paragraphs));
  });

  test("leaves an entity named as what every object has as it is written", () => {
    const html = inherited.cases.map((each) => each.html);
    expect(html.length).toBeGreaterThan(6);
    const read = nativeHTML(native)("lydie", html);
    expect(read).toEqual(jsHTML(plume)("lydie", html));
    for (const [index, { paragraphs }] of inherited.cases.entries())
      expect(JSON.stringify(read[index])).toContain(JSON.stringify(paragraphs[0]));
  });

  test("reads HTML nested deeply, and refuses what no page is", () => {
    const nested = (tag: string, count: number) =>
      `<${tag}>`.repeat(count) + "x" + `</${tag}>`.repeat(count);
    const read = (html: string) => nativeHTML(native)("lydie", [html])[0];
    expect(read(nested("div", 1500))).toEqual(jsHTML(plume)("lydie", [nested("div", 1500)])[0]!);
    expect(read(nested("blockquote", 300))).toEqual(
      jsHTML(plume)("lydie", [nested("blockquote", 300)])[0]!,
    );
    expect(read(nested("div", 5000))).toEqual({ error: "RangeError" });
    expect(read(nested("blockquote", 1000))).toEqual({ error: "RangeError" });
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
