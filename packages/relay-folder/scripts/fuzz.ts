// bun scripts/fuzz.ts --seeds=1-60 --steps=80 [--disk] [--log]
import { parseArgs } from "node:util";

import { fuzz } from "../test/fuzz.ts";

const { values } = parseArgs({
  options: {
    seeds: { type: "string", default: "1-60" },
    steps: { type: "string", default: "80" },
    disk: { type: "boolean", default: false },
    log: { type: "boolean", default: false },
  },
});
const [from = 1, to = from] = values.seeds.split("-").map(Number);
const failed: number[] = [];
let conflicts = 0;
for (let seed = from; seed <= to; seed++) {
  const result = await fuzz(seed, Number(values.steps), { disk: values.disk, log: values.log });
  conflicts += result.conflicts;
  if (!result.problems.length) continue;
  failed.push(seed);
  console.log(`seed ${seed}: ${result.problems.length} problems in ${Math.round(result.ms)} ms`);
  for (const problem of result.problems.slice(0, 12)) console.log(`  ${problem.slice(0, 700)}`);
}
const total = to - from + 1;
console.log(`${total - failed.length} of ${total} seeds pass, ${conflicts} conflict copies`);
if (failed.length) console.log(`failed: ${failed.join(" ")}`);
process.exit(failed.length ? 1 : 0);
