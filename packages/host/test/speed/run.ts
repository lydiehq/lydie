// How fast the core is without compiled JavaScript, as on the phone:
//
//   bun run speed [--size small|daily|large] [--only operation] [--samples 5] [--jit] [--check] [--plans]
//     [--show 'set a value'] [--json <file>]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { emptyQueues, openInProcessStore, readersBehind } from "../../../store/test/native.ts";
import { judge, KNOWN } from "./budgets.ts";
import { bunClock, isInterpreted } from "./machine.ts";
import { createResults, median } from "./measure.ts";
import { plansOf } from "./plans.ts";
import { syncFrom } from "./server.ts";
import { measureTyping } from "./typing.ts";
import { screenQueries, walk } from "./walk.ts";
import type { Seen } from "./walk.ts";
import { KEEP_ALL, SIZES, workspaceOf } from "./workspace.ts";
import type { Size } from "./workspace.ts";

const { values } = parseArgs({
  options: {
    size: { type: "string", default: "daily" },
    only: { type: "string", default: "" },
    samples: { type: "string", default: "5" },
    jit: { type: "boolean", default: false },
    check: { type: "boolean", default: false },
    plans: { type: "boolean", default: false },
    json: { type: "string" },
    show: { type: "string" },
  },
});

if (values.check && values.jit)
  throw new Error("The budgets are for JavaScript without its compilers");
if (!(values.size in SIZES)) throw new Error(`No size ${values.size}`);
const size = values.size as Size;
if (!values.jit && process.env.BUN_JSC_useJIT === undefined) {
  // Made here, where JavaScript is compiled.
  (await workspaceOf(size)).dispose();
  const { exitCode } = Bun.spawnSync([process.execPath, ...process.argv.slice(1)], {
    env: { ...process.env, BUN_JSC_useJIT: "0" },
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(exitCode);
}
const interpreted = isInterpreted();
if (interpreted === values.jit)
  throw new Error(
    `JavaScript is ${interpreted ? "not " : ""}compiled here: BUN_JSC_useJIT had no effect`,
  );

const { copy, seeded, dispose } = await workspaceOf(size);
const empty = mkdtempSync(join(tmpdir(), "lydie-speed-"));
const results = createResults();
const seen: Seen = new Map();
try {
  await walk({
    device: {
      clock: bunClock(),
      open: (heard) => openInProcessStore(copy(), { mode: "synced", ...KEEP_ALL, heard }),
      async checkReaders(store) {
        if ((await readersBehind(store)) > 0)
          throw new Error("A reader does not see what was written");
      },
      async syncFrom(store) {
        await emptyQueues(store);
        return syncFrom(store);
      },
    },
    seeded,
    results,
    seen,
    samples: Number(values.samples),
    only: values.only,
    show: values.show,
  });
  let stores = 0;
  await measureTyping({
    clock: bunClock(),
    open: (mode, heard) =>
      openInProcessStore(join(empty, `${++stores}.sqlite`), { mode, ...KEEP_ALL, heard }),
    results,
    only: values.only,
  });
  const summary = results.summary();
  const pace = median(Object.values(summary).map((result) => result.pace));
  const width = Math.max(...Object.keys(summary).map((name) => name.length));
  const num = (value: number) => value.toFixed(1).padStart(8);
  console.log(
    `\n${size}, ${interpreted ? "interpreted" : "compiled"}; this machine took ${pace.toFixed(2)} of the reference's time\n`,
  );
  console.log(
    `${"".padEnd(width)}       ms  settled      sql  statements  reruns${interpreted ? "  on a phone  budget" : ""}`,
  );
  let failed = 0;
  for (const [name, r] of Object.entries(summary)) {
    const said = [
      `${name.padEnd(width)} ${num(r.ms)} ${num(r.settledMs)} ${num(r.sqlMs)}`,
      `${String(r.statements).padStart(10)}  ${String(r.reruns).padStart(6)}`,
    ];
    if (interpreted) {
      const { budget, ms, verdict } = judge(size, name, r);
      if (verdict === "over" || verdict === "known, and now within") failed++;
      const known = verdict === "known" ? `: ${KNOWN[size]![name]}` : "";
      said.push(`${num(ms)} ${String(budget).padStart(9)}  ${verdict}${known}`);
    }
    console.log(said.join("  "));
  }
  if (failed > 0) console.log(`\n${failed} to look at`);
  if (values.check && failed > 0) process.exitCode = 1;
  if (values.json) writeFileSync(values.json, JSON.stringify({ size, interpreted, pace, summary }));
  if (values.plans) {
    const names = new Map(
      screenQueries(seeded, { recent: seeded.notes.slice(100, 116) }).map((q) => [q.sql, q.name]),
    );
    const store = await openInProcessStore(copy(), { mode: "synced", ...KEEP_ALL });
    for (const { name, scans, sorts } of await plansOf(store, seen, names))
      console.log(`\n${name}\n  ${[...scans, ...sorts].join("\n  ")}`);
    await store.close();
  }
} finally {
  dispose();
  rmSync(empty, { recursive: true, force: true });
}
process.exit();
