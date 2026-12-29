// Compiles the generated Swift and has it read every recording. Needs Xcode's swiftc, so it is not
// part of `bun run check`: run `bun run screens:swift` after changing a contract or the generator.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyPatches } from "@lydie/contract/screens";
import type { Recording } from "@lydie/contract/screens";

import { contracts } from "./contracts.ts";
import { describeTypes, GENERATED } from "./generate.ts";
import { RECORDINGS } from "./recordings.ts";
import { capital } from "./types.ts";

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
  if (!cases.length) throw new Error(`No recordings in ${RECORDINGS}`);
  const input = join(dir, "cases.json");
  writeFileSync(input, JSON.stringify(cases));
  const program = join(dir, "check");
  // The screens there are, for main.swift.
  const list = join(dir, "Screens.swift");
  const typesOf = contracts.map(({ name }) => {
    const types = ["State", "Action", "Effect"].map((part) => `${capital(name)}${part}.self`);
    return `  "${name}": Types(${types.join(", ")}),`;
  });
  // Every union there is, each given a case that a newer core may say.
  const unions = describeTypes().all.flatMap((each) =>
    each.is === "union"
      ? [
          `  ("${each.name}", { if case .unknown("fromTheFuture") = try JSONDecoder().decode(${each.name}.self, from: newer("${each.tag}")) { true } else { false } }),`,
        ]
      : [],
  );
  writeFileSync(
    list,
    `import Foundation
let screens: [String: Types] = [
${typesOf.join("\n")}
]
private func newer(_ tag: String) -> Data { Data("{\\"\\(tag)\\":\\"fromTheFuture\\",\\"more\\":[1]}".utf8) }
let unions: [(name: String, passes: () throws -> Bool)] = [
${unions.join("\n")}
]
`,
  );
  const main = join(import.meta.dir, "swift-check/main.swift");
  run(["swiftc", "-O", "-o", program, ...sources, list, main]);
  run([program, input]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
