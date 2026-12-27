import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import type { Recording } from "@lydie/contract/screens";

import { collectionScripts } from "./collection-scripts.ts";
import { generateTypes, outOfDate } from "./generate.ts";
import { kotlin } from "./kotlin.ts";
import { recordingFile, RECORDINGS, replayRecording } from "./recordings.ts";
import { swift } from "./swift.ts";
import { declarations } from "./types.ts";
import type { Schema } from "./types.ts";

test("the generated types are those of the contracts (else: bun run screens)", () => {
  expect(outOfDate(generateTypes())).toEqual([]);
});

describe("recordings", () => {
  test("there is one of every script, and no other", () => {
    const names = collectionScripts.map((script) => basename(recordingFile(script)));
    expect(readdirSync(RECORDINGS).sort()).toEqual(names.sort());
  });

  for (const script of collectionScripts) {
    test(`${script.screen}: ${script.about}`, async () => {
      const recording = JSON.parse(readFileSync(recordingFile(script), "utf8")) as Recording;
      const { start: _, steps, version: __, ...said } = recording;
      const { steps: asked, ...rest } = JSON.parse(JSON.stringify(script)) as typeof script;
      expect(said, "the script is another: bun run screens").toEqual(rest);
      expect(steps.map((step) => step.do)).toEqual(asked.map((step) => step.do));
      expect(await replayRecording(recording)).toEqual([]);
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
    Color: { type: "string", enum: ["default", "red"] },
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
    expect(text).toContain(
      "polymorphicDefaultDeserializer(Body::class) { Body.Unknown.serializer() }",
    );
  });

  test("Swift", () => {
    const text = swift(types, "x");
    expect(text).toContain("public struct Row: Codable, Equatable, Sendable, Identifiable {");
    expect(text).toContain("public var `default`: Int");
    expect(text).toContain("case list(List)");
    expect(text).toContain("default: self = .unknown(value)");
  });

  test("what a shell could not read is refused", () => {
    const union = { anyOf: [{ type: "string" }, { type: "number" }] };
    expect(() => declared(object({ a: union }))).toThrow("root.a: a union without a tag");
    expect(() => declared({ oneOf: [object({ a: { type: "string" } })] })).toThrow("without a tag");
    expect(() => declared({ type: "string", enum: ["unknown"] })).toThrow("the value unknown");
  });
});
