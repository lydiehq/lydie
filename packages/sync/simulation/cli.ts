// bun simulation/cli.ts, from packages/sync. README.md has what it is for.
//   --seed 7 | --plan file       one run; --log says everything that happened; exits 1 when it goes wrong
//   --found                      every plan of found/, one line of JSON each (found.test.ts)
//   [--from 1] [--seeds 100 | --minutes 10] [--workers 4] [--out dir]
//                                many seeds; the first plan of each way of going wrong is made small
//                                (--until "a kind,another": stops at the first of these)
//   --no-shrink, --steps n, --devices n, --plant "a name of mutants.ts"
import { readdirSync } from "node:fs";
import { join } from "node:path";

import type { Kind } from "./facts.ts";
import { KNOWN } from "./known.ts";
import { mutants } from "./mutants.ts";
import type { Plan } from "./plan.ts";
import { plant } from "./plant.ts";
import { installWorld } from "./world.ts";

const args = process.argv.slice(2);
const has = (name: string) => args.includes(`--${name}`);
const flag = (name: string) => (has(name) ? args[args.indexOf(`--${name}`) + 1] : undefined);

const from = Number(flag("from") ?? 1);
const workers = Number(flag("workers") ?? 1);
if (workers > 1) {
  const at = args.indexOf("--workers");
  const others = args.toSpliced(at, 2);
  const start = others.indexOf("--from");
  if (start >= 0) others.splice(start, 2);
  const running = Array.from({ length: workers }, (_, n) =>
    // Far enough apart that no seed is played twice.
    Bun.spawn(
      [process.execPath, import.meta.path, ...others, "--from", `${from + n * 10_000_000}`],
      {
        stdio: ["ignore", "inherit", "inherit"],
      },
    ),
  );
  const codes = await Promise.all(running.map(({ exited }) => exited));
  process.exit(codes.every((code) => code === 0) ? 0 : 1);
}

// Before the libraries are loaded: some keep the random source they find then.
installWorld();
const planted = flag("plant");
if (planted !== undefined) {
  const mutant = mutants[planted];
  if (!mutant) throw new Error(`No planted bug has the name ${planted}`);
  plant(mutant);
}
const { play } = await import("./run.ts");
const { makePlan, withoutReleased } = await import("./plan.ts");
const { shrink } = await import("./shrink.ts");

const file = flag("plan");
const one = flag("seed");
const shape = {
  ...(has("steps") ? { steps: Number(flag("steps")) } : {}),
  ...(has("devices") ? { devices: Number(flag("devices")) } : {}),
};
const started = Bun.nanoseconds();
const seconds = () => (Bun.nanoseconds() - started) / 1e9;

if (has("found")) {
  // How long each thing takes comes from the seed. A few others keep a plan telling after a change that
  // has nothing to do with it moved everything by a millisecond.
  const PACES = 8;
  const dir = join(import.meta.dir, "found");
  const playAll = async (plan: Plan) => {
    const kinds = new Set<Kind>();
    let detail = "";
    for (let n = 0; n < PACES; n++) {
      const { violations } = await play({ ...plan, seed: plan.seed + n });
      for (const violation of violations) {
        kinds.add(violation.kind);
        detail ||= `seed ${plan.seed + n}: ${violation.kind}: ${violation.detail}`;
      }
    }
    return { kinds: [...kinds], detail };
  };
  for (const file of readdirSync(dir).sort()) {
    const plan = (await Bun.file(join(dir, file)).json()) as Plan;
    const name = file.replace(/\.json$/, "");
    const result = {
      name,
      ...(await playAll(plan)),
      otherwise: { kinds: [] as Kind[], detail: "" },
    };
    if (KNOWN[name]?.released)
      for (const instead of [{}, { phone: true }] as const)
        if (result.otherwise.kinds.length === 0)
          result.otherwise = await playAll(withoutReleased(plan, instead));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
  process.exit(0);
}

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

const minutes = flag("minutes");
const count = Number(flag("seeds") ?? (minutes === undefined ? 100 : Infinity));
const deadline = minutes === undefined ? Infinity : Number(minutes) * 60;
const out = flag("out");
const ends = flag("until")?.split(",") ?? [];
// One plan for each way of going wrong is enough to look at.
const seen = new Map<string, number>();
// In a plan that goes wrong as one of known.ts does.
async function isKnown(plan: Plan, kind: Kind): Promise<boolean> {
  const alike = Object.values(KNOWN).filter(
    (known) =>
      known.kind === kind &&
      known.acts.every((name) => plan.steps.some(({ act }) => act.do === name)),
  );
  if (alike.some(({ released }) => !released)) return true;
  if (alike.length === 0 || !plan.devices.some(({ released }) => released)) return false;
  const { violations } = await play(withoutReleased(plan));
  return violations.every((violation) => violation.kind !== kind);
}
const total = { seeds: 0, known: 0, events: 0, seconds: 0, operations: 0 };
for (let seed = from; seed < from + count && seconds() < deadline; seed++) {
  const plan = makePlan(seed, shape);
  const report = await play(plan);
  total.seeds++;
  total.events += report.events;
  total.seconds += report.seconds;
  total.operations += report.operations;
  for (const kind of new Set(report.violations.map((violation) => violation.kind))) {
    if (ends.length > 0 && !ends.includes(kind)) continue;
    if (await isKnown(plan, kind)) {
      total.known++;
      continue;
    }
    if (ends.length > 0) {
      console.log(`found ${kind} at seed ${seed}`);
      process.exit(1);
    }
    const times = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, times);
    if (times > 1) continue;
    const isSame = async (candidate: Plan) =>
      (await play(candidate)).violations.some((violation) => violation.kind === kind) &&
      !(await isKnown(candidate, kind));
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
console.log({ from, ...total, took: seconds(), failures: Object.fromEntries(seen) });
process.exit(seen.size > 0 ? 1 : 0);
