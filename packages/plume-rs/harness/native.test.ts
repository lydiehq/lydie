import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readCases } from "./cases";
import { jsEngine, prosemirror, runCase } from "./engine";
import { generateCase, Generator } from "./generate";
import { nativeEngine, requireLibrary } from "./native";
import { mixSeed, Random } from "./random";
import { jsYjs, loadYjs, nativeYjs } from "./yjs";
import { compareYjs, runYjs, yjsCase } from "./yjs-cases";
import type { YCase } from "./yjs-cases";

describe("the native library", () => {
  const native = nativeEngine(requireLibrary());

  test("answers the kept cases as ProseMirror does", () => {
    const reference = jsEngine("prosemirror", prosemirror);
    const cases = readCases();
    expect(cases.length).toBeGreaterThan(200);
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

  test("answers the kept sessions of Yjs replicas byte for byte", async () => {
    const [reference, own] = [jsYjs("yjs", await loadYjs()), nativeYjs(native)];
    const dir = join(import.meta.dir, "../yjs-cases");
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const kept = JSON.parse(readFileSync(join(dir, file), "utf8")) as { case: YCase };
      expect({ file, found: compareYjs(reference, [own], kept.case) }).toEqual({
        file,
        found: null,
      });
    }
  });

  test("answers sessions of Yjs replicas byte for byte, its own and mixed with Yjs's", async () => {
    const [reference, own] = [jsYjs("yjs", await loadYjs()), nativeYjs(native)];
    const converged = { bytes: 0, content: 0, nothing: 0 };
    for (let i = 0; i < 600; i++) {
      const seed = mixSeed(2027, i);
      const test = yjsCase(seed);
      const engines = i % 2 ? [own, reference] : [own];
      expect({ seed, found: compareYjs(reference, engines, test) }).toEqual({ seed, found: null });
      const ran = runYjs(engines, test).converged;
      if (ran) converged[ran]++;
    }
    expect(converged.bytes).toBeGreaterThan(200);
    expect(converged.nothing).toBe(0);
  });
});
