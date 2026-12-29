// `bun harness/fuzz-plume.ts [--minutes 5] [--cases n] [--seed s] [--workers 2]`: random work on random
// documents through Plume's JavaScript engine and the native one. With `--shared` the documents are pages
// in Yjs, with someone in the web editor on the other end; with `--failing` reading or showing the page fails for a
// while too, which takes a library with the feature `faults`. A case that differs is shrunk
// and written to plume-cases/.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { intentCase } from "./generate-intents";
import { failingCase, sharedCase } from "./generate-shared";
import { jsPlume, nativePlume, runPair, shrinkPair } from "./intents";
import type { Difference } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { loadPlume } from "./plume";
import { writePlumeCase } from "./plume-cases";
import { mixSeed } from "./random";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "5" },
    cases: { type: "string", default: "Infinity" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    workers: { type: "string", default: "2" },
    worker: { type: "string" },
    keep: { type: "string", default: "6" },
    shared: { type: "boolean", default: false },
    failing: { type: "boolean", default: false },
  },
});

type Stats = {
  cases: number;
  operations: number;
  calls: number;
  mismatches: number;
  threw: number;
  misfits: number;
  caught: number;
};
const none = (): Stats => ({
  cases: 0,
  operations: 0,
  calls: 0,
  mismatches: 0,
  threw: 0,
  misfits: 0,
  caught: 0,
});

const brief = (value: string) => (value.length > 1500 ? `${value.slice(0, 1500)}…` : value);

// Where two long answers part.
function parting({ want, got }: Difference): string {
  let at = 0;
  while (at < want.length && want[at] === got[at]) at++;
  const from = Math.max(0, at - 160);
  return `  want …${brief(want.slice(from, at + 300))}\n  got  …${brief(got.slice(from, at + 300))}`;
}

async function work(worker: number): Promise<Stats> {
  const native = nativePlume(nativeEngine(requireLibrary()));
  const isShared = values.shared || values.failing;
  const reference = isShared
    ? jsPlume("plume", await loadPlume([], [], {}), await loadPlume([], [], { unguarded: true }))
    : jsPlume("plume", await loadPlume());
  const end = performance.now() + Number(values.minutes) * 60_000;
  const stats = none();
  const seed = mixSeed(Number(values.seed), worker);
  const seen = new Map<string, number>();
  const told = new Set<string>();
  while (performance.now() < end && stats.cases < Number(values.cases)) {
    const current = mixSeed(seed, stats.cases);
    const make = values.failing ? failingCase : values.shared ? sharedCase : intentCase;
    const test = make(current);
    if (process.env.PLUME_TRACE) writeFileSync(process.env.PLUME_TRACE, String(current));
    stats.cases++;
    stats.operations += test.ops.length;
    const { difference, calls, threw, misfit, caught } = runPair(reference, native, test);
    stats.calls += calls;
    if (threw) stats.threw++;
    if (misfit) stats.misfits++;
    if (caught) stats.caught++;
    for (const odd of [threw, misfit, caught]) {
      const kind = odd?.replace(/\d+|"[^"]*"$/g, "#").slice(0, 60);
      if (!kind || told.has(kind) || told.size > 25) continue;
      told.add(kind);
      console.error(`odd in JavaScript, seed ${current}: ${odd!.slice(0, 240)}`);
    }
    if (!difference) continue;
    stats.mismatches++;
    const op = test.ops[difference.index];
    const name = !op ? difference.method : "name" in op ? `${op.do}-${op.name}` : op.do;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count > 1 || stats.mismatches > Number(values.keep)) continue;
    const small = shrinkPair(reference, native, test);
    const found = runPair(reference, native, small).difference!;
    const path = writePlumeCase(
      `${name}-${current}`,
      `Found by the fuzzer, seed ${current}.`,
      small,
    );
    console.error(`${path}\n  ${JSON.stringify(small)}\n${parting(found)}`);
  }
  return stats;
}

// Workers start again every few minutes: the library keeps every schema it has opened.
async function rounds(worker: number, total: Stats & { crashed: boolean }) {
  const end = performance.now() + Number(values.minutes) * 60_000;
  for (let round = 0; performance.now() < end; round++) {
    const minutes = Math.min(10, (end - performance.now()) / 60_000);
    const flags = { ...values, minutes, worker: worker + round * 1000 };
    const args = Object.entries(flags).flatMap(([name, value]) =>
      typeof value === "boolean" ? (value ? [`--${name}`] : []) : [`--${name}`, String(value)],
    );
    const trace = process.env.PLUME_TRACE ?? join(tmpdir(), `plume-case-${process.pid}-${worker}`);
    writeFileSync(trace, "none");
    // The time is looked at between cases, so one that does not end is ended from here.
    const child = Bun.spawn([process.execPath, import.meta.path, ...args], {
      stdout: "pipe",
      stderr: "inherit",
      env: { ...process.env, PLUME_TRACE: trace },
      timeout: Math.ceil((minutes + 0.5) * 60_000),
      killSignal: "SIGKILL",
    });
    const text = await new Response(child.stdout).text();
    if ((await child.exited) !== 0) {
      const last = readFileSync(trace, "utf8");
      console.error(`Worker ${flags.worker} of seed ${values.seed} died or hung in case ${last}`);
      total.crashed = true;
      return;
    }
    rmSync(trace, { force: true });
    const stats = JSON.parse(text) as Stats;
    for (const key of Object.keys(stats) as (keyof Stats)[]) total[key] += stats[key];
    if (Number.isFinite(Number(values.cases))) return;
  }
}

if (values.worker !== undefined) {
  console.log(JSON.stringify(await work(Number(values.worker))));
  // What a case left waiting is not waited for.
  process.exit(0);
} else {
  const total = { ...none(), crashed: false };
  await Promise.all(Array.from({ length: Number(values.workers) }, (_, i) => rounds(i, total)));
  console.log(
    `seed ${values.seed}: ${total.cases} cases, ${total.operations} operations, ${total.calls} answers ` +
      `compared, ${total.mismatches} mismatches; ${total.threw} cases where both threw, ` +
      `${total.misfits} where JavaScript's patches do not fit its view, ${total.caught} where both caught an error`,
  );
  if (!total.cases) console.error("Nothing was run");
  process.exit(total.crashed || total.caught || total.mismatches || !total.cases ? 1 : 0);
}
