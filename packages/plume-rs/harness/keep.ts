// `bun harness/keep.ts`: writes the cases that are kept without having failed: ones for what the
// fuzzer once found or nearly missed, and a sample of random ones for `cargo test`, which has no
// ProseMirror to compare with.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { casesDir, writeCase } from "./cases";
import type { Failing } from "./compare";
import type { Input } from "./engine";
import { generateCase } from "./generate";
import { mixSeed } from "./random";
import type { Json } from "./runner";
import { namedSchemas } from "./schemas";

const text = (value: string): Json => ({ type: "text", text: value });
const doc = (...content: Json[]): Json => ({ type: "doc", content });
const p = (...content: Json[]): Json => ({ type: "paragraph", content });
const test = namedSchemas.test as unknown as Json;

const named: { [name: string]: [about: string, failing: Failing] } = {
  "number-ties": [
    "Of two shortest decimals that are as close, JavaScript writes the even one.",
    {
      schema: namedSchemas.lydie as unknown as Json,
      doc: doc({ type: "heading", attrs: { level: 279529430437833.12 } }),
      ops: [
        { op: "json" },
        { op: "setNodeAttribute", pos: 0, attr: "level", value: 2100000000000000.2 },
        { op: "setNodeAttribute", pos: 0, attr: "level", value: 0.0000012 },
        { op: "setNodeAttribute", pos: 0, attr: "level", value: 1.5e-7 },
      ],
    },
  ],
  "endless-expressions": [
    "Repeats of what can be empty: JavaScript runs out of stack (or time), which is a RangeError.",
    {
      schema: test,
      doc: doc(p()),
      ops: ["image{0,1}+", "(image?)+", "((image?)+)*", "image{0}+", "(image*)*"].map((expr) => ({
        op: "parseContent",
        expr,
      })),
    },
  ],
  "endless-slice": [
    "A slice of an atom with content that is open at its end and fits nowhere: ProseMirror never returns.",
    {
      schema: {
        nodes: {
          doc: { content: "p+" },
          p: { content: "text*" },
          card: { atom: true, content: "p+" },
          text: {},
        },
      },
      doc: doc({ type: "p" }),
      ops: [
        {
          op: "trReplace",
          from: 1,
          to: 1,
          slice: { content: [{ type: "card" }], openStart: 0, openEnd: 1 },
        },
        { op: "json" },
      ],
    },
  ],
  "half-surrogates": [
    "Positions between the halves of a surrogate pair, and halves that find each other.",
    {
      schema: test,
      doc: doc(p(text("a😀b\ud83d")), p(text("\ude00c"))),
      ops: [
        { op: "resolve", pos: 3 },
        { op: "slice", from: 0, to: 3, parents: false },
        { op: "join", pos: 7, depth: 1, force: true },
        { op: "delete", from: 2, to: 3 },
        { op: "invertAll" },
        { op: "json" },
      ],
    },
  ],
  "inherited-names": [
    "Attribute values with the names of what every JavaScript object inherits.",
    {
      schema: namedSchemas.lydie as unknown as Json,
      doc: doc({ type: "directive", attrs: { name: "", attrs: {} }, content: [p()] }),
      ops: [
        {
          op: "diff",
          other: doc({
            type: "directive",
            attrs: { name: "", attrs: { toString: 1 } },
            content: [p()],
          }),
        },
        {
          op: "diff",
          other: doc({
            type: "directive",
            attrs: { name: "", attrs: { other: 1 } },
            content: [p()],
          }),
        },
      ],
    },
  ],
};

for (const [name, [about, failing]] of Object.entries(named)) writeCase(name, about, failing);

for (const [kind, size] of [
  ["document", 7000],
  ["session", 12_000],
] as const) {
  const sample: string[] = [];
  for (let i = 0; sample.length < 120; i++) {
    const seed = mixSeed(4000, i);
    const { schema, input, expected } = generateCase(seed, 5, kind);
    if (input.length + schema.length + expected.length > size) continue;
    if (!(JSON.parse(input) as Input).ops.length && !schemaErrors(expected)) continue;
    sample.push(
      `{"about":"Seed ${seed}.","schema":${schema},"input":${input},"expected":${expected}}\n`,
    );
  }
  writeFileSync(join(casesDir, `random-${kind}s.jsonl`), sample.join(""));
}

function schemaErrors(expected: string): boolean {
  return expected.includes("Error");
}
