// bun scripts/fuzz.ts --seeds=1-60 --steps=80 [--log]: three folders on a cloud in memory.
import { parseArgs } from "node:util";

import { fuzz } from "../test/fuzz.ts";

const { values } = parseArgs({
  options: {
    seeds: { type: "string", default: "1-60" },
    steps: { type: "string", default: "80" },
    log: { type: "boolean", default: false },
  },
});
const [from = 1, to = from] = values.seeds.split("-").map(Number);
const failed: number[] = [];
let copies = 0;
for (let seed = from; seed <= to; seed++) {
  const result = await fuzz(seed, Number(values.steps), values.log);
  copies += result.copies;
  if (!result.problems.length) continue;
  failed.push(seed);
  for (const problem of result.problems.slice(0, 8))
    console.log(`seed ${seed}: ${problem.slice(0, 600)}`);
}
const total = to - from + 1;
console.log(`${total - failed.length} of ${total} seeds pass, ${copies} conflict copies`);
if (failed.length) console.log(`failed: ${failed.join(" ")}`);
process.exit(failed.length ? 1 : 0);
