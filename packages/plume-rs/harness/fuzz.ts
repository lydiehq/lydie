// `bun harness/fuzz.ts [--minutes 5] [--cases n] [--seed s] [--workers 4]`: random cases through
// ProseMirror and the native library, until the time is up. A case that differs is shrunk and
// written to cases/.
import { parseArgs } from "node:util";

import { writeCase } from "./cases";
import { compareCase, firstMismatch, shrink } from "./compare";
import { jsEngine, prosemirror, runCase } from "./engine";
import type { Input } from "./engine";
import { generateCase } from "./generate";
import type { Kind } from "./generate";
import { nativeEngine, nativeLibrary } from "./native";
import { mixSeed } from "./random";
import type { Json } from "./runner";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "5" },
    cases: { type: "string", default: "Infinity" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    workers: { type: "string", default: "4" },
    worker: { type: "string" },
    keep: { type: "string", default: "8" },
    // "document", "session" or "any".
    kind: { type: "string", default: "any" },
  },
});

type Stats = { cases: number; operations: number; mismatches: number };

async function work(worker: number): Promise<Stats> {
  const file = nativeLibrary();
  if (!file) throw new Error("No native library: run `cargo build --release` first");
  const native = nativeEngine(file);
  const reference = jsEngine("prosemirror", prosemirror);
  const end = performance.now() + Number(values.minutes) * 60_000;
  const stats: Stats = { cases: 0, operations: 0, mismatches: 0 };
  const seed = mixSeed(Number(values.seed), worker);
  const seen = new Map<string, number>();
  while (performance.now() < end && stats.cases < Number(values.cases)) {
    const current = mixSeed(seed, stats.cases);
    const { schema, input, expected } = generateCase(current, 8, values.kind as Kind);
    const parsed = JSON.parse(input) as Input;
    const { ops } = parsed;
    stats.cases++;
    stats.operations += ops.length;
    if (expected === runCase(native, schema, input)) continue;
    const { op } = firstMismatch(ops, expected, runCase(native, schema, input))!;
    stats.mismatches++;
    const count = (seen.get(op) ?? 0) + 1;
    seen.set(op, count);
    if (count > 2 || stats.mismatches > Number(values.keep)) continue;
    const small = shrink(
      reference,
      native,
      { schema: JSON.parse(schema) as Json, ...parsed },
      4000,
    );
    const { expected: want, actual } = compareCase(reference, native, small)!;
    const path = writeCase(`${op}-${current}`, `Found by the fuzzer, seed ${current}.`, small);
    console.error(`${path}\n  want ${brief(want)}\n  got  ${brief(actual)}`);
  }
  return stats;
}

function brief(value: unknown): string {
  return (JSON.stringify(value) ?? "nothing").slice(0, 1200);
}

type Total = Stats & { crashed: boolean };

// Workers start again every few minutes: the library keeps every schema it has opened.
async function rounds(worker: number, total: Total) {
  const end = performance.now() + Number(values.minutes) * 60_000;
  for (let round = 0; performance.now() < end; round++) {
    const minutes = Math.min(10, (end - performance.now()) / 60_000);
    const flags = { ...values, minutes, worker: worker + round * 1000 };
    const args = Object.entries(flags).flatMap(([name, value]) => [`--${name}`, String(value)]);
    const child = Bun.spawn([process.execPath, import.meta.path, ...args], {
      stdout: "pipe",
      stderr: "inherit",
    });
    const text = await new Response(child.stdout).text();
    if ((await child.exited) !== 0) {
      console.error(`Worker ${flags.worker} of seed ${values.seed} died`);
      total.crashed = true;
      return;
    }
    const stats = JSON.parse(text) as Stats;
    for (const key of ["cases", "operations", "mismatches"] as const) total[key] += stats[key];
    if (Number.isFinite(Number(values.cases))) return;
  }
}

if (values.worker !== undefined) {
  console.log(JSON.stringify(await work(Number(values.worker))));
} else {
  const started = performance.now();
  const total: Total = { cases: 0, operations: 0, mismatches: 0, crashed: false };
  const workers = Array.from({ length: Number(values.workers) }, (_, i) => rounds(i, total));
  await Promise.all(workers);
  const minutes = ((performance.now() - started) / 60_000).toFixed(1);
  console.log(
    `seed ${values.seed}: ${total.cases} cases, ${total.operations} operations, ` +
      `${total.mismatches} mismatches in ${minutes} minutes, ${workers.length} workers`,
  );
  process.exit(total.crashed || total.mismatches ? 1 : 0);
}
