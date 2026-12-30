// `bun harness/fuzz-html.ts [--minutes 2] [--seed s]`: made-up HTML through both readers and writers.
import { parseArgs } from "node:util";

import { compareHTML, htmlCase, jsHTML, nativeHTML, shrinkHTML } from "./html";
import { nativeEngine, requireLibrary } from "./native";
import { loadPlume } from "./plume";
import { mixSeed } from "./random";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "2" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
  },
});
const reference = jsHTML(await loadPlume());
const native = nativeHTML(nativeEngine(requireLibrary()));
const end = performance.now() + Number(values.minutes) * 60_000;
let texts = 0;
let mismatches = 0;
for (let i = 0; performance.now() < end; i++) {
  const test = htmlCase(mixSeed(Number(values.seed), i));
  texts += test.html.length;
  const found = compareHTML(reference, native, test);
  if (!found) continue;
  mismatches++;
  if (mismatches > 5) continue;
  const { definition, html, want, got } = shrinkHTML(reference, native, found);
  console.error(`${definition}: ${JSON.stringify(html)}`);
  console.error(`  want ${JSON.stringify(want)}\n  got  ${JSON.stringify(got)}`);
}
console.log(`seed ${values.seed}: ${texts} texts, ${mismatches} mismatches`);
process.exit(mismatches || !texts ? 1 : 0);
