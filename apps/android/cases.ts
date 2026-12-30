// bun cases.ts <file>: every recording, with the State after each of its steps as the core's own code makes it.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { applyPatches } from "@lydie/contract/screens";
import type { Recording } from "@lydie/contract/screens";

const RECORDINGS = join(import.meta.dir, "../../packages/contract/generated/screens/recordings");

const cases = readdirSync(RECORDINGS).map((name) => {
  const recording = JSON.parse(readFileSync(join(RECORDINGS, name), "utf8")) as Recording;
  let { state } = recording.start;
  const states = recording.steps.map(({ expect }) => (state = applyPatches(state, expect.patches)));
  return { name, recording, states };
});
if (cases.length === 0) throw new Error(`No recordings in ${RECORDINGS}`);
writeFileSync(process.argv[2]!, JSON.stringify(cases));
