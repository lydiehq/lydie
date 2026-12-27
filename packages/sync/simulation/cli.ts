// bun simulation/cli.ts [--seeds 1000] [--from 1] [--seed 7] [--plan file] [--log] [--no-shrink] [--out dir]
import { join } from "node:path";

import type { Plan } from "./plan.ts";
import { installWorld } from "./world.ts";

const args = process.argv.slice(2);
const has = (name: string) => args.includes(`--${name}`);
const flag = (name: string) => (has(name) ? args[args.indexOf(`--${name}`) + 1] : undefined);

// Before the libraries are loaded: some keep the random source they find then.
installWorld();
const { play } = await import("./run.ts");
const { makePlan } = await import("./plan.ts");
const { shrink } = await import("./shrink.ts");

const file = flag("plan");
const one = flag("seed");
const shape = {
  ...(has("steps") ? { steps: Number(flag("steps")) } : {}),
  ...(has("devices") ? { devices: Number(flag("devices")) } : {}),
};
const started = Bun.nanoseconds();
const seconds = () => (Bun.nanoseconds() - started) / 1e9;

if (file !== undefined || one !== undefined) {
  const plan = file ? ((await Bun.file(file).json()) as Plan) : makePlan(Number(one), shape);
  const { log, ...report } = await play(plan, { log: has("log"), traceTimers: has("log") });
  if (has("log"))
    for (const { after, device, act } of plan.steps)
      console.log(`+${after} d${device + 1} ${JSON.stringify(act)}`);
  for (const line of log) console.log(line);
  console.log({ ...report, took: seconds() });
  process.exit(report.violations.length > 0 ? 1 : 0);
}

const from = Number(flag("from") ?? 1);
const count = Number(flag("seeds") ?? 100);
const out = flag("out");
// One plan for each way of going wrong is enough to look at.
const seen = new Map<string, number>();
const total = { events: 0, seconds: 0, operations: 0 };
for (let seed = from; seed < from + count; seed++) {
  const plan = makePlan(seed, shape);
  const report = await play(plan);
  total.events += report.events;
  total.seconds += report.seconds;
  total.operations += report.operations;
  for (const kind of new Set(report.violations.map((violation) => violation.kind))) {
    const times = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, times);
    if (times > 1) continue;
    const isSame = async (candidate: Plan) =>
      (await play(candidate)).violations.some((violation) => violation.kind === kind);
    const small = has("no-shrink") ? plan : await shrink(plan, isSame);
    const { violations } = await play(small);
    console.log(
      `\nseed ${seed}: ${kind}, ${small.devices.length} device(s), ${small.steps.length} steps`,
    );
    for (const { after, device, act } of small.steps)
      console.log(`  +${after} d${device + 1} ${JSON.stringify(act)}`);
    for (const violation of violations)
      console.log(`  ${violation.kind}: ${violation.detail.slice(0, 600)}`);
    if (out) {
      const name = `${kind.replace(/[^a-z]+/g, "-")}-${seed}.json`;
      await Bun.write(join(out, name), `${JSON.stringify({ expect: kind, ...small }, null, 2)}\n`);
    }
  }
}
console.log({ seeds: count, ...total, took: seconds(), failures: Object.fromEntries(seen) });
process.exit(seen.size > 0 ? 1 : 0);
