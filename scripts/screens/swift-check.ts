// Compiles the generated Swift and has it read every recording. Needs Xcode's swiftc, so it is not
// part of `bun run check`: run `bun run screens:swift` after changing a contract or the generator.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyPatches } from "@lydie/contract/screens";
import type { Recording } from "@lydie/contract/screens";

import { GENERATED } from "./generate.ts";
import { RECORDINGS } from "./recordings.ts";

const swiftDir = join(GENERATED, "swift");
const sources = [
  join(import.meta.dir, "../../packages/contract/src/screens/native/ScreenSupport.swift"),
  ...readdirSync(swiftDir).map((name) => join(swiftDir, name)),
];

function run(command: string[]) {
  const { exitCode } = Bun.spawnSync(command, { stdout: "inherit", stderr: "inherit" });
  if (exitCode !== 0) throw new Error(`${command[0]} failed`);
}

const dir = mkdtempSync(join(tmpdir(), "lydie-swift-"));
try {
  run(["swiftc", "-typecheck", "-swift-version", "6", ...sources]);
  const cases = readdirSync(RECORDINGS).map((name) => {
    const recording = JSON.parse(readFileSync(join(RECORDINGS, name), "utf8")) as Recording;
    let { state } = recording.start;
    const states = recording.steps.map(
      ({ expect }) => (state = applyPatches(state, expect.patches)),
    );
    return { recording, states };
  });
  const input = join(dir, "cases.json");
  writeFileSync(input, JSON.stringify(cases));
  const program = join(dir, "check");
  run(["swiftc", "-O", "-o", program, ...sources, join(import.meta.dir, "swift-check/main.swift")]);
  run([program, input]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
