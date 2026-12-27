// `bun harness/bench.ts`: the native engine against ProseMirror on the same documents and
// operations, on this machine. The native loop runs inside the library, so neither side pays for
// crossing over or for JSON.
import { prosemirror } from "./engine";
import { nativeEngine, nativeLibrary } from "./native";
import { readSchema, Runner } from "./runner";
import type { Json, Op } from "./runner";
import { namedSchemas } from "./schemas";

const file = nativeLibrary();
if (!file) throw new Error("No native library: run `cargo build --release` first");
const native = nativeEngine(file);

const words = "The quick brown fox jumps over the lazy dog and runs into the deep forest. ";
const textOf = (value: string, marks?: Json): Json =>
  marks ? { type: "text", text: value, marks } : { type: "text", text: value };
const paragraph = (i: number): Json => ({
  type: "paragraph",
  content: [
    textOf(`${i} ${words}`),
    textOf("important", [{ type: "strong" }]),
    textOf(` ${words}`),
    textOf("link", [{ type: "link", attrs: { href: `https://example.com/${i}`, title: null } }]),
    textOf("."),
  ],
});
const list = (i: number): Json => ({
  type: "bullet_list",
  content: [0, 1, 2].map((j) => ({ type: "list_item", content: [paragraph(i * 10 + j)] })),
});
const blocks = 2000;
const doc: Json = {
  type: "doc",
  content: Array.from({ length: blocks }, (_, i) => (i % 10 === 9 ? list(i) : paragraph(i))),
};

const schemaText = JSON.stringify(namedSchemas.test);
const schema = readSchema(prosemirror, JSON.parse(schemaText));
const opened = native.openSchema(schemaText);
if ("error" in opened) throw new Error(opened.error);
const { id } = opened;

const start = new Runner(prosemirror, schema, doc).doc;
let middle = Math.floor(start.content.size / 2);
while (!start.resolve(middle).parent.isTextblock || start.resolve(middle).depth !== 1) middle++;
const $middle = start.resolve(middle);
const slice = start.slice($middle.before(1) - 200, $middle.after(1) + 200).toJSON() as Json;

const operations: { [name: string]: Op } = {
  "type a character": {
    op: "trReplace",
    from: middle,
    to: middle,
    slice: { content: [textOf("a")] },
  },
  "paste three blocks (fitter)": { op: "trReplace", from: middle, to: middle, slice },
  "split a paragraph": { op: "split", pos: middle, depth: 1 },
  "delete across ten blocks": { op: "deleteRange", from: middle, to: middle + 1700 },
  "mark ten blocks": { op: "addMark", from: middle, to: middle + 1700, mark: { type: "em" } },
  "wrap in a quote": { op: "wrap", from: middle, to: middle, type: "blockquote", attrs: null },
  "read the document's JSON": { op: "parse" },
  "check the document": { op: "check" },
};

const { Transform } = prosemirror.transform;
const { Node } = prosemirror.model;

function jsTime(op: Op, times: number): number {
  const runner = new Runner(prosemirror, schema, doc);
  const given = op.slice ? runner.slice(op.slice) : null;
  const mark = op.mark ? runner.mark(op.mark) : null;
  const quote = schema.nodes.blockquote!;
  const run: { [name: string]: () => unknown } = {
    parse: () => Node.fromJSON(schema, doc),
    check: () => start.check(),
    trReplace: () => new Transform(start).replace(op.from, op.to, given!),
    split: () => new Transform(start).split(op.pos, op.depth),
    deleteRange: () => new Transform(start).deleteRange(op.from, op.to),
    addMark: () => new Transform(start).addMark(op.from, op.to, mark!),
    wrap: () => {
      const range = start.resolve(op.from).blockRange()!;
      const wrapping = prosemirror.transform.findWrapping(range, quote)!;
      return new Transform(start).wrap(range, wrapping);
    },
  };
  const work = run[op.op]!;
  const began = performance.now();
  for (let i = 0; i < times; i++) work();
  return ((performance.now() - began) / times) * 1000;
}

function nativeTime(op: Op, times: number): number {
  const input = JSON.stringify({ schema: id, doc, op, times });
  const { nanoseconds } = JSON.parse(native.call("bench", input)) as { nanoseconds: number };
  return nanoseconds / times / 1000;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
console.log(`${blocks} blocks, ${start.content.size} positions; microseconds, median of 9 rounds`);
for (const [name, op] of Object.entries(operations)) {
  const times = op.op === "parse" || op.op === "check" ? 10 : 200;
  jsTime(op, times * 5);
  const js = median(Array.from({ length: 9 }, () => jsTime(op, times)));
  const rust = median(Array.from({ length: 9 }, () => nativeTime(op, times)));
  console.log(
    `${name.padEnd(30)} JavaScript ${js.toFixed(1).padStart(8)}  Rust ${rust.toFixed(1).padStart(8)}  ` +
      `${(js / rust).toFixed(1)}x`,
  );
}
