import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describeTypes, generateTypes, outOfDate } from "./generate.ts";
import { kotlin } from "./kotlin.ts";
import { readLedger } from "./ledger.ts";
import { recordingFile, RECORDINGS, recordOne, scripts } from "./recordings.ts";
import { swift } from "./swift.ts";
import { declarations } from "./types.ts";
import type { Schema } from "./types.ts";

test("the generated types are those of the contracts (else: bun run screens)", () => {
  expect(outOfDate(generateTypes())).toEqual([]);
});

// kotlinx.serialization reads a case it does not know only where the union's module is in `ScreenJson`. Reading it
// for real takes the compilers: `bun run screens:swift`, and `:contracts:test` in apps/android.
test("the Kotlin reads a case of any union that it does not know", () => {
  const files = [...generateTypes()].filter(([path]) => path.endsWith(".kt"));
  const list = files.find(([path]) => basename(path) === "ScreenModules.kt")![1];
  const read = files.flatMap(([, text]) => {
    const module = /^val (\w+) = SerializersModule/m.exec(text)?.[1];
    if (!module || !new RegExp(`\\b${module}\\b`).test(list)) return [];
    return [...text.matchAll(/polymorphicDefaultDeserializer\((\w+)::class\) \{ \1\.Unknown/g)].map(
      ([, name]) => name!,
    );
  });
  const unions = describeTypes().all.flatMap((each) => (each.is === "union" ? [each.name] : []));
  expect(unions.length).toBeGreaterThan(40);
  expect(read.sort()).toEqual(unions.sort());
  const support = readFileSync(
    join(import.meta.dir, "../../packages/contract/src/screens/native/ScreenSupport.kt"),
    "utf8",
  );
  expect(support).toContain("serializersModule = screenModules\n");
});

test("every app does all of the screens it has, or says why not (scripts/screens/uis.ts)", () => {
  expect(readLedger().problems).toEqual([]);
});

describe("recordings", () => {
  test("there is one of every script, and no other", () => {
    const names = scripts.map((script) => basename(recordingFile(script)));
    expect(readdirSync(RECORDINGS).sort()).toEqual(names.sort());
  });

  for (const script of scripts) {
    test(`${script.screen}: ${script.about}`, async () => {
      const { text, wrong } = await recordOne(script);
      expect(wrong).toEqual([]);
      // Told step by step first, which says more than two long texts do.
      const recorded: unknown = JSON.parse(readFileSync(recordingFile(script), "utf8"));
      expect(JSON.parse(text), "if this is meant: bun run screens").toEqual(recorded);
    });
  }
});

const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({
  type: "object",
  properties,
  required,
});
const declared = (root: Schema, defs: Record<string, Schema> = {}) =>
  declarations([root], defs, (id) => id);

describe("types from a schema", () => {
  const defs: Record<string, Schema> = {
    Body: {
      oneOf: [
        object({ kind: { type: "string", const: "none" } }),
        object({
          kind: { type: "string", const: "list" },
          rows: { type: "array", items: { $ref: "#/$defs/Row" } },
          color: { $ref: "#/$defs/Color" },
          note: { anyOf: [{ type: "string" }, { type: "null" }] },
        }),
      ],
    },
    Row: object({ id: { type: "string" }, default: { type: "integer" } }),
    Color: { type: "string", enum: ["default", "red", "dark-red"] },
  };
  const types = declared({ $ref: "#/$defs/Body" }, defs);

  test("Kotlin", () => {
    const text = kotlin(types, "x", "testModule");
    expect(text).toContain('@JsonClassDiscriminator("kind")\nsealed interface Body {');
    expect(text).toContain('@SerialName("none")\n    data object None : Body');
    // Inside `Body` a plain `List` would be its own case of that name.
    expect(text).toContain("val rows: kotlin.collections.List<Row>,");
    expect(text).toContain("val color: Color = Color.Unknown,");
    expect(text).toContain("val note: String? = null,");
    expect(text).toContain('@SerialName("default") Default,');
    expect(text).toContain('@SerialName("dark-red") DarkRed,');
    expect(text).toContain(
      "polymorphicDefaultDeserializer(Body::class) { Body.Unknown.serializer() }",
    );
  });

  test("a type without a field", () => {
    const none = declared({ $ref: "#/$defs/None" }, { None: object({}) });
    expect(kotlin(none, "x", "testModule")).toContain("@Serializable\ndata object None\n");
    expect(swift(none, "x")).toContain("public init() {");
  });

  test("Swift", () => {
    const text = swift(types, "x");
    expect(text).toContain("public struct Row: Codable, Equatable, Sendable, Identifiable {");
    expect(text).toContain("public var `default`: Int");
    expect(text).toContain("case list(List)");
    expect(text).toContain('case darkRed = "dark-red"');
    expect(text).toContain("default: self = .unknown(value)");
  });

  test("what a shell could not read is refused", () => {
    const union = { anyOf: [{ type: "string" }, { type: "number" }] };
    expect(() => declared(object({ a: union }))).toThrow("root.a: a union without a tag");
    expect(() => declared({ oneOf: [object({ a: { type: "string" } })] })).toThrow("without a tag");
    expect(() => declared({ type: "string", enum: ["unknown"] })).toThrow("the value unknown");
  });
});
