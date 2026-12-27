import { describe, expect, test } from "bun:test";

import { readCases } from "./cases";
import { jsEngine, prosemirror, runCase } from "./engine";
import { findMutants } from "./gate";
import { generateCase, Generator } from "./generate";
import { nativeEngine, nativeLibrary } from "./native";
import { mixSeed, Random } from "./random";

const library = nativeLibrary();
const cases = readCases();

test("the harness finds every planted bug", async () => {
  const found = await findMutants(1, 30_000);
  expect(found.filter(({ mismatch }) => !mismatch).map(({ name }) => name)).toEqual([]);
}, 120_000);

test("ProseMirror still answers the kept cases as it did", () => {
  const reference = jsEngine("prosemirror", prosemirror);
  for (const { name, case: kept } of cases) {
    const answer = runCase(reference, JSON.stringify(kept.schema), JSON.stringify(kept.input));
    expect({ name, answer: JSON.parse(answer) }).toEqual({ name, answer: kept.expected } as never);
  }
});

describe.skipIf(!library)("the native library", () => {
  const native = library ? nativeEngine(library) : (undefined as never);

  test("answers the kept cases as ProseMirror does", () => {
    const reference = jsEngine("prosemirror", prosemirror);
    for (const { name, case: kept } of cases) {
      const input = [JSON.stringify(kept.schema), JSON.stringify(kept.input)] as const;
      expect({ name, answer: runCase(native, ...input) }).toEqual({
        name,
        answer: runCase(reference, ...input),
      });
    }
  });

  test("answers new cases as ProseMirror does", () => {
    for (let i = 0; i < 5000; i++) {
      const { seed, schema, input, expected } = generateCase(mixSeed(2024, i));
      const answer = runCase(native, schema, input);
      if (answer !== expected) expect({ seed, answer }).toEqual({ seed, answer: expected });
    }
  });

  test("writes numbers and strings as JSON.stringify does", () => {
    const random = new Random(7);
    const generator = new Generator(random, {} as never);
    const bits = new DataView(new ArrayBuffer(8));
    const any = () => {
      bits.setUint32(0, random.int(2 ** 32));
      bits.setUint32(4, random.int(2 ** 32));
      return bits.getFloat64(0);
    };
    const units = () =>
      String.fromCharCode(
        ...Array.from({ length: random.int(12) }, () =>
          random.int(random.pick([0x30, 0x80, 0x10000]) as number),
        ),
        ...Array.from({ length: random.int(3) }, () => 0xd800 + random.int(0x800)),
      );
    for (let i = 0; i < 300; i++) {
      const values = Array.from({ length: 200 }, () => [any(), generator.number(), units()]);
      const text = JSON.stringify(values);
      expect(native.call("echo", text)).toBe(JSON.stringify(JSON.parse(text)));
    }
  });
});
