// `bun harness/bench.ts [blocks]`: the same changes to the same long document in Rust and in
// JavaScript, each run by a program of its own. Phones run JavaScript without a JIT, so the last
// column is the one that counts.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { prosemirror } from "./engine";
import { readSchema } from "./runner";
import type { Json, Op } from "./runner";
import { namedSchemas } from "./schemas";

const JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";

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
const blocks = Number(process.argv[2] ?? 2000);
const doc: Json = {
  type: "doc",
  content: Array.from({ length: blocks }, (_, i) => (i % 10 === 9 ? list(i) : paragraph(i))),
};

const test = namedSchemas.test!;
const start = prosemirror.model.Node.fromJSON(readSchema(prosemirror, test), doc);
let middle = Math.floor(start.content.size / 2);
while (!start.resolve(middle).parent.isTextblock || start.resolve(middle).depth !== 1) middle++;
const $middle = start.resolve(middle);
const slice = start.slice($middle.before(1) - 200, $middle.after(1) + 200).toJSON() as Json;
const typed: Json = { content: [textOf("a")] };
const long = middle + 1700;

const operations: { [name: string]: Op } = {
  "type a character": { op: "trReplace", from: middle, to: middle, slice: typed },
  "paste three blocks": { op: "trReplace", from: middle, to: middle, slice },
  "split a paragraph": { op: "split", pos: middle, depth: 1 },
  "delete across ten blocks": { op: "deleteRange", from: middle, to: long },
  "mark ten blocks": { op: "addMark", from: middle, to: long, mark: { type: "em" } },
  "wrap in a quote": { op: "wrap", from: middle, type: "blockquote" },
  "document from parsed JSON": { op: "parse" },
  "check the document": { op: "check" },
};

const input = { schema: test, doc, ops: Object.values(operations) };
const dir = mkdtempSync(join(tmpdir(), "plume-rs-bench-"));
const output = (command: string[]): number[] => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, { cwd: join(import.meta.dir, "..") });
  if (exitCode !== 0) throw new Error(`${command[0]} failed: ${stderr.toString()}`);
  return JSON.parse(stdout.toString()) as number[];
};
try {
  const file = join(dir, "input.json");
  await Bun.write(file, JSON.stringify(input));
  await Bun.write(join(dir, "input.js"), `globalThis.BENCH = ${JSON.stringify(input)};`);
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "bench-js.ts")],
    outdir: dir,
    format: "iife",
    target: "browser",
  });
  if (!built.success) throw new AggregateError(built.logs, "bundling the benchmark failed");
  const cargo = ["cargo", "run", "-q", "--release", "-p", "plume-ffi", "--example", "bench", "--"];
  const rust = output([...cargo, file]);
  const jsc = (...flags: string[]) =>
    existsSync(JSC) ? output([JSC, ...flags, join(dir, "input.js"), built.outputs[0]!.path]) : null;
  const jit = jsc();
  const plain = jsc("--useJIT=false");
  const cell = (value: number | undefined) => (value?.toFixed(1) ?? "-").padStart(10);
  const times = (value: number | undefined, own: number) =>
    (value ? `${(value / own).toFixed(1)}x` : "-").padStart(8);
  console.log(`${blocks} blocks, ${start.content.size} positions; microseconds`);
  console.log(`${"".padEnd(28)}      Rust       JIT                no JIT`);
  Object.keys(operations).forEach((name, i) => {
    const own = rust[i]!;
    console.log(
      `${name.padEnd(28)}${cell(own)}${cell(jit?.[i])}${times(jit?.[i], own)}` +
        `${cell(plain?.[i])}${times(plain?.[i], own)}`,
    );
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
