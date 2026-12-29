// `bun run mutants [--shard 0/8] [--jobs 2]`: cargo-mutants on the ports (.cargo/mutants.toml). Exits 1 when
// more than CEILING in a hundred survive the tests. Its lists are in mutants.out/.
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { temporary } from "./temporary";

// Lower it when tests are added.
const CEILING = 25;

const root = join(import.meta.dir, "..");
// cargo-mutants builds in a copy of this folder, and plume-engine takes files from the one beside it.
const dir = temporary("mutants");
symlinkSync(join(root, "../plume"), join(dir, "plume"));
const { exitCode } = Bun.spawnSync(["cargo", "mutants", "--no-shuffle", ...process.argv.slice(2)], {
  cwd: root,
  // Not in a build folder others use: cargo takes a bug left there for the engine.
  env: { ...process.env, TMPDIR: dir, CARGO_TARGET_DIR: undefined },
  stdio: ["inherit", "inherit", "inherit"],
});
rmSync(dir, { recursive: true, force: true });
// 2: some survived; 3: some hung, which is noticed too. The others are its own failures.
if (![0, 2, 3].includes(exitCode ?? 1)) process.exit(1);

const lines = (name: string) =>
  readFileSync(join(root, `mutants.out/${name}.txt`), "utf8")
    .split("\n")
    .filter(Boolean).length;
const survived = lines("missed");
const run = survived + lines("caught") + lines("timeout");
const rate = run ? (survived / run) * 100 : Number.NaN;
console.log(`${run} run, ${survived} survived: ${rate.toFixed(0)}% (at most ${CEILING}%)`);
process.exit(rate <= CEILING ? 0 : 1);
