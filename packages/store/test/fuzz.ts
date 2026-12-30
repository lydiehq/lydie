// `bun test/fuzz.ts [--minutes 5] [--seed s] [--workers 2] [--length 25] [--check stores|undo|two|uploaded|all]`:
// random operations on the memory store and SQLite, which must agree on every answer and row, and
// on the memory store with each change undone and done again; and SQLite's changes on a server that
// stores rows as Postgres does. A failure is shrunk and printed;
// `--save` writes it to packages/runtime/conformance/recordings/found/.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { findings, openMemoryHost, workspaceSeed } from "@lydie/runtime/conformance";
import { readSeed, writeRecording } from "@lydie/runtime/conformance/files";
import {
  mixSeed,
  randomCase,
  runBoth,
  runInterleaved,
  runUndone,
  runUploaded,
  shrink,
  signature,
} from "@lydie/runtime/conformance/fuzz";
import type { Case, Check, Failure } from "@lydie/runtime/conformance/fuzz";
import { record } from "@lydie/runtime/conformance/scripts";

import { openNodeStore } from "../src/node.ts";
import { reusedStores } from "./conformance-host.ts";

process.env.TZ = "UTC";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "5" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    workers: { type: "string", default: "2" },
    length: { type: "string", default: "25" },
    check: { type: "string", default: "all" },
    save: { type: "boolean", default: false },
    worker: { type: "string" },
  },
});

const known = findings((await workspaceSeed()).ids).flatMap((f) => f.signature ?? []);
const isKnown = (failure: Failure) => known.some((pattern) => pattern.test(signature(failure)));

type Stats = { cases: number; actions: number; failures: Record<string, number> };

async function work(worker: number): Promise<Stats> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-fuzz-"));
  const open = await reusedStores((mode) =>
    openNodeStore({ path: join(dir, `${mode}.sqlite`), mode, maintenanceDelayMs: 2 ** 31 - 1 }),
  );
  const memory = { open: openMemoryHost };
  const all: Record<string, { check: Check; people: 1 | 2 }> = {
    stores: { people: 1, check: (s, source) => runBoth(memory, { open }, s, source, isKnown) },
    undo: { people: 1, check: (s, source) => runUndone(memory, s, source, isKnown) },
    two: { people: 2, check: (s, source) => runInterleaved(memory, s, source, isKnown) },
    uploaded: { people: 1, check: (s, source) => runUploaded({ open }, s, source, isKnown) },
  };
  const checks = values.check === "all" ? Object.values(all) : [all[values.check]!];
  if (!checks[0]) throw new Error(`--check is all or one of ${Object.keys(all).join(", ")}`);

  const stats: Stats = { cases: 0, actions: 0, failures: {} };
  const seeds = [readSeed("workspace"), null];
  const end = performance.now() + Number(values.minutes) * 60_000;
  while (performance.now() < end) {
    const number = stats.cases++;
    const at = mixSeed(mixSeed(Number(values.seed), worker), number);
    console.log(at);
    const setting = { mode: at & 1 ? "hosted" : "local", seed: seeds[(at >> 1) & 1]! } as const;
    const { check, people } = checks[number % checks.length]!;
    const length = Number(values.length);
    const { actions, failure } = await randomCase(check, setting, at, length, people);
    stats.actions += actions.length;
    if (!failure) continue;
    const kind = signature(failure);
    stats.failures[kind] = (stats.failures[kind] ?? 0) + 1;
    if (stats.failures[kind]! > 1) continue;
    const small = await shrink(check, { ...setting, actions }, failure);
    console.error(`${kind} (seed ${at}, ${small.case.actions.length} actions)`);
    console.error(`  ${small.failure.what.slice(0, 700)}`);
    for (const action of small.case.actions)
      console.error(`  ${JSON.stringify(action).slice(0, 900)}`);
    if (values.save) await save(small.case, kind, small.failure.what, at);
  }
  rmSync(dir, { recursive: true, force: true });
  return stats;
}

async function save({ mode, seed, actions }: Case, kind: string, what: string, at: number) {
  const name = `${kind.replace(/[^\w]+/g, "-")}-${at}`.toLowerCase();
  const about = `Found by the fuzzer (seed ${at}). ${what.slice(0, 300)}`;
  const recording = await record({ name: kind, about, mode, steps: actions }, seed);
  console.error(`  ${writeRecording(`found/${name}`, recording)}`);
}

if (values.worker !== undefined) {
  console.log(JSON.stringify(await work(Number(values.worker))));
  process.exit(0);
}
const total: Stats = { cases: 0, actions: 0, failures: {} };
const flags = Object.entries(values).flatMap(([name, value]) =>
  value === true ? [`--${name}`] : value ? [`--${name}`, value] : [],
);
const workers = Array.from({ length: Number(values.workers) }, async (_, worker) => {
  const child = Bun.spawn(
    [process.execPath, import.meta.path, ...flags, "--worker", String(worker)],
    { stdout: "pipe", stderr: "inherit" },
  );
  // The case each worker is at, then what it found. One that is long over its time is in a loop.
  let last = "";
  let text = "";
  const late = setTimeout(() => child.kill(), (Number(values.minutes) + 2) * 60_000);
  for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
    text = (text + chunk).slice(-100_000);
    last = /(\d+)\n[^\n]*$/.exec(text)?.[1] ?? last;
  }
  clearTimeout(late);
  if (await child.exited) throw new Error(`Worker ${worker} stopped at the case of seed ${last}`);
  const stats = JSON.parse(text.trimEnd().split("\n").at(-1)!) as Stats;
  total.cases += stats.cases;
  total.actions += stats.actions;
  for (const [kind, count] of Object.entries(stats.failures))
    total.failures[kind] = (total.failures[kind] ?? 0) + count;
});
await Promise.all(workers);
console.log(`seed ${values.seed}: ${total.cases} cases, ${total.actions} actions`);
for (const [kind, count] of Object.entries(total.failures)) console.log(`${count} × ${kind}`);
if (!total.cases) console.log("nothing was run");
process.exit(Object.keys(total.failures).length || !total.cases ? 1 : 0);
