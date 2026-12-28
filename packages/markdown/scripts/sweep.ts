// Whether parsing takes time in proportion to the text for every shape in test/shapes.ts: each is read
// at three sizes, a quarter apart, and may take two or three times its share. Ratios, not times, and
// processor time, so a slow or busy machine says the same. BUN_JSC_useJIT=0 for the phone's case.
//   bun scripts/sweep.ts [--max 2048] [--few] [--only <part of a name>]
import { parseArgs } from "node:util";

import { parseMdast } from "../src/syntax";
import { DEFINED, FEW, NOT_LINEAR, SHAPES } from "../test/shapes";

const { values } = parseArgs({
  options: {
    max: { type: "string", default: "2048" },
    few: { type: "boolean", default: false },
    only: { type: "string", default: "" },
  },
});
const max = Number(values.max);
// The square of a large text is near 16. What micromark moves in memory to join pieces of text comes to
// 9 or 10 there; in a small one other costs hide part of the square.
const LIMIT = max >= 10_000 ? 12 : 8;
// Below this a measurement is mostly the machine's noise.
const LEAST_MS = 4;

function measure(text: string): number {
  const before = process.cpuUsage();
  parseMdast(text);
  return process.cpuUsage(before).user / 1000;
}

function growth(shape: (n: number) => string, end: string) {
  const small = measure(shape(Math.round(max / 4)) + end);
  // One that takes the cube of its length would not come back.
  if (small > 60_000) return { small, large: Infinity, ratio: Infinity };
  const large = measure(shape(max) + end);
  return { small, large, ratio: large / Math.max(LEAST_MS, small) };
}

const chosen = SHAPES.filter(
  ([name]) => (!values.few || FEW.has(name)) && name.includes(values.only) && !NOT_LINEAR.has(name),
);
if (chosen.length === 0 || (values.few && !values.only && chosen.length !== FEW.size)) {
  throw new Error(`Only ${chosen.length} shapes have such a name`);
}
let found = 0;
for (const [name, shape] of chosen) {
  measure(shape(Math.round(max / 16)));
  for (const end of ["", DEFINED]) {
    let least = growth(shape, end);
    // A collection of garbage in the middle of one is not a finding: it would not be there each time.
    for (let again = 0; again < 2 && least.ratio > LIMIT; again++) {
      const next = growth(shape, end);
      if (next.ratio < least.ratio) least = next;
    }
    if (least.ratio <= LIMIT) continue;
    found++;
    const { small, large, ratio } = least;
    console.log(
      `${name}${end ? ", with definitions" : ""}: ${small.toFixed(0)} ms, then ${large.toFixed(0)} ms for four times the text (${ratio.toFixed(1)}×)`,
    );
  }
}
console.log(`${chosen.length} shapes up to ${max}: ${found} not in proportion`);
process.exitCode = found > 0 ? 1 : 0;
