// `bun harness/fuzz-yjs.ts [--minutes 2] [--seed s] [--mixed]`: made-up sessions of Yjs replicas, each
// answer byte for byte. With `--mixed` the replicas are the library's and Yjs's in turn.
import { parseArgs } from "node:util";

import { nativeEngine, requireLibrary } from "./native";
import { mixSeed } from "./random";
import { jsYjs, loadYjs, nativeYjs } from "./yjs";
import { compareYjs, runYjs, shrinkYjs, yjsCase } from "./yjs-cases";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "2" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    mixed: { type: "boolean", default: false },
  },
});
const reference = jsYjs("yjs", await loadYjs());
const native = nativeYjs(nativeEngine(requireLibrary()));
const engines = values.mixed ? [native, reference] : [native];
const end = performance.now() + Number(values.minutes) * 60_000;
const count = {
  cases: 0,
  steps: 0,
  answers: 0,
  bytes: 0,
  content: 0,
  nothing: 0,
  crossed: 0,
  mismatches: 0,
};
for (let i = 0; performance.now() < end; i++) {
  const seed = mixSeed(Number(values.seed), i);
  const test = yjsCase(seed);
  count.cases++;
  count.steps += test.steps.length;
  const found = compareYjs(reference, engines, test);
  if (!found) {
    const { answers, converged } = runYjs(engines, test);
    count.answers += answers.length;
    if (converged) count[converged]++;
    if (converged === "nothing") console.error(`seed ${seed}: the replicas end apart`);
    continue;
  }
  // One client id used twice, and not a panic: README, "What is compared less strictly".
  if (new Set(test.clients).size < test.clients.length && found.at >= 0) {
    console.error(`seed ${seed}: one client id used twice, and another end`);
    count.crossed++;
    continue;
  }
  if (++count.mismatches > 5) continue;
  const { case: small, at, want, got } = shrinkYjs(reference, engines, found);
  console.error(`seed ${seed}: ${JSON.stringify(small)}`);
  console.error(`  answer ${at}\n  want ${JSON.stringify(want)}\n  got  ${JSON.stringify(got)}`);
}
console.log(`seed ${values.seed}: ${JSON.stringify(count)}`);
process.exit(count.mismatches || count.nothing || !count.cases ? 1 : 0);
