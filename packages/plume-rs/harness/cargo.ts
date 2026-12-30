// `bun run test:cargo`: `cargo test`, and that it ran what there is: no test ignored, no crate with
// fewer than harness/floors.json says, and every recording but those known to be skipped.
import { join } from "node:path";

import floors from "./floors.json";

const root = join(import.meta.dir, "..");

function cargo(...args: string[]): string {
  const { exitCode, stdout } = Bun.spawnSync(["cargo", "test", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "inherit",
  });
  const text = stdout.toString();
  if (exitCode !== 0) {
    console.log(text);
    process.exit(1);
  }
  return text;
}

const wrong: string[] = [];
for (const [crate, least] of Object.entries(floors.tests)) {
  const counts = [
    ...cargo("-p", crate).matchAll(/^test result: ok\. (\d+) passed;.* (\d+) ignored;/gm),
  ];
  const sum = (group: number) => counts.reduce((total, match) => total + Number(match[group]), 0);
  console.log(`${crate}: ${sum(1)} tests`);
  if (sum(1) < least) wrong.push(`${crate} ran ${sum(1)} tests, not ${least}`);
  if (sum(2)) wrong.push(`${crate} ignored ${sum(2)} tests`);
}

const replayed = cargo("-p", "plume-engine", "--test", "recordings", "--", "--nocapture");
const summary = /^(\d+) passed \(\d+ steps\), (\d+) skipped, 0 failed$/m.exec(replayed);
if (!summary) wrong.push("the recordings' test did not say how many it replayed");
else {
  const [line, passed, skipped] = summary;
  console.log(`recordings: ${line}`);
  for (const skip of replayed.match(/^skip .*$/gm) ?? []) console.log(`  ${skip}`);
  if (Number(passed) < floors.recordings.passed)
    wrong.push(`${passed} recordings replayed, not ${floors.recordings.passed}`);
  if (Number(skipped) > floors.recordings.skipped)
    wrong.push(`${skipped} recordings skipped, not ${floors.recordings.skipped}`);
}
for (const line of wrong) console.error(line);
process.exit(wrong.length ? 1 : 0);
