// `bun harness/bench-plume.ts [--rounds 3] [--memory]`: Plume's host in Rust and in JavaScript as a phone runs it,
// without a JIT: the time of single calls, JSON in and out included, and the memory a long page
// takes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createHost } from "../../plume/src/index";
import type { Call, Measure } from "./bench-plume-js";
import type { Json } from "./runner";

const JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";
const { values } = parseArgs({
  options: { rounds: { type: "string", default: "3" }, memory: { type: "boolean" } },
});

const words = "The quick brown fox jumps over the lazy dog and runs into the deep forest. ";
const text = (value: string, ...marks: Json[]): Json => ({ type: "text", text: value, marks });
const paragraph = (i: number): Json => ({
  type: "paragraph",
  content: [
    text(`${i} ${words}`),
    text("important", { type: "bold" }),
    text(` ${words}`),
    text("link", { type: "link", attrs: { href: `https://example.com/${i}`, title: null } }),
    text("."),
  ],
});
const paragraphs = (count: number) => Array.from({ length: count }, (_, i) => paragraph(i));
const configOf = (count: number) =>
  JSON.stringify({ doc: { type: "doc", content: paragraphs(count) }, mac: false });

const measures: { [name: string]: Measure } = {};
for (const count of [1500, 10_000]) {
  const open = configOf(count);
  const host = createHost();
  const { blocks } = JSON.parse(host.open(open)) as { blocks: { key: string }[] };
  const middle = (offset: number) => ({ block: blocks[count >> 1]!.key, offset });
  const intent = (type: string, more: object): Call => [
    "dispatch",
    JSON.stringify({ type, ...more }),
  ];
  const select = intent("select", { anchor: middle(20), head: middle(20) });
  const name = `${count.toLocaleString("en")} paragraphs`;
  measures[`open, ${name}`] = { open, before: [], each: [] };
  measures[`keystroke, ${name}`] = {
    open,
    before: [select],
    each: Array.from({ length: 120 }, (_, i) =>
      intent("edit", { from: middle(20 + i), to: middle(20 + i), text: "a", applied: true }),
    ),
  };
  measures[`split, ${name}`] = {
    open,
    before: [select],
    each: Array.from({ length: 30 }, () => intent("split", {})),
  };
  const fragment = { content: paragraphs(50) };
  measures[`paste 50 blocks, ${name}`] = {
    open,
    before: [select],
    each: Array.from({ length: 10 }, () => intent("paste", { fragment })),
  };
  const find = (query: string): Measure => ({
    open,
    before: [select],
    each: Array.from({ length: 6 }, () => ["find", JSON.stringify({ query })]),
  });
  measures[`find, one match, ${name}`] = find("777 the");
  measures[`find, one in every block, ${name}`] = find("important");
}

const median = (times: number[]) => times.sort((a, b) => a - b)[times.length >> 1]!;
const dir = mkdtempSync(join(tmpdir(), "plume-rs-bench-"));
const root = join(import.meta.dir, "..");
const run = (command: string[]) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(command, { cwd: root });
  if (exitCode !== 0) throw new Error(`${command.join(" ")} failed: ${stderr.toString()}`);
  return { out: stdout.toString(), errors: stderr.toString() };
};
try {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "bench-plume-js.ts")],
    outdir: dir,
    format: "iife",
    target: "browser",
    minify: true,
  });
  if (!built.success) throw new AggregateError(built.logs, "bundling the benchmark failed");
  run(["cargo", "build", "-q", "--release", "-p", "plume-ffi", "--examples"]);
  const target = process.env.CARGO_TARGET_DIR ?? join(root, "target");
  const write = async (name: string, input: Measure[]) => {
    const json = join(dir, `${name}.json`);
    await Bun.write(json, JSON.stringify(input));
    await Bun.write(join(dir, `${name}.js`), `globalThis.BENCH = ${JSON.stringify(input)};`);
    return {
      Rust: [join(target, "release/examples/bench_plume"), json],
      "no JIT": [JSC, "--useJIT=false", join(dir, `${name}.js`), built.outputs[0]!.path],
      JIT: [JSC, join(dir, `${name}.js`), built.outputs[0]!.path],
    };
  };

  const commands = await write("times", values.memory ? [] : Object.values(measures));
  // The best round's median: on a busy machine the others measure the neighbours.
  const times = Object.values(commands).map((command) => {
    const rounds = Array.from({ length: Number(values.rounds) }, () =>
      (JSON.parse(run(command).out) as number[][]).map(median),
    );
    return rounds[0]!.map((_, i) => Math.min(...rounds.map((round) => round[i]!)) / 1000);
  });
  const cell = (value: number) => value.toFixed(value < 10 ? 2 : 0).padStart(9);
  console.log(`${"milliseconds".padEnd(48)}     Rust   no JIT      JIT   Rust to no JIT`);
  Object.keys(values.memory ? {} : measures).forEach((name, i) => {
    const [rust, plain, jit] = times.map((all) => all[i]!) as [number, number, number];
    console.log(
      `${name.padEnd(48)}${cell(rust)}${cell(plain)}${cell(jit)}${(plain / rust).toFixed(1).padStart(14)}x`,
    );
  });

  // The peak footprint of a program that reads what a host sends from a file and opens the page:
  // the input and the answer count too.
  const memory = async (count: number) => {
    const file = join(dir, `open-${count}.json`);
    await Bun.write(file, JSON.stringify([configOf(count)]));
    await Bun.write(`${file}.js`, `globalThis.OPEN = ${JSON.stringify(file)};`);
    const js = [`${file}.js`, built.outputs[0]!.path];
    const all = [
      [join(target, "release/examples/memory"), file],
      [JSC, "--useJIT=false", ...js],
      [JSC, ...js],
    ];
    return all.map((command) => {
      const peaks = Array.from({ length: 3 }, () => {
        const { errors } = run(["/usr/bin/time", "-l", ...command]);
        return Number(/(\d+)\s+peak memory footprint/.exec(errors)![1]) / 1e6;
      });
      return Math.min(...peaks);
    });
  };
  const empty = await memory(1);
  const long = await memory(10_000);
  ["Rust", "no JIT", "JIT"].forEach((name, i) =>
    console.log(
      `${name}: peak ${long[i]!.toFixed(0)} MB with 10,000 paragraphs, ${empty[i]!.toFixed(0)} MB with one`,
    ),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
