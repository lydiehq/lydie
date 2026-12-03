// Temporary: bun .race/run.ts <new|old> <runs>. "old": bridge.ts and converge.test.ts of 0835e2f7.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [which = "new", runs = "25"] = process.argv.slice(2);
const src = join(import.meta.dir, "../packages/bridge-fs/src");
const show = (f: string) => {
  const r = Bun.spawnSync(["git", "show", `0835e2f7:packages/bridge-fs/src/${f}`]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString();
};
const original = readFileSync(join(src, "bridge.ts"), "utf8");
const bridge = which === "old" ? show("bridge.ts") : original;
let test =
  which === "old" ? show("converge.test.ts") : readFileSync(join(src, "converge.test.ts"), "utf8");
// Cleanup is not what is compared: a stalled disk must not count as a failure of either.
const hook = /afterEach\(cleanup(, 60_000)?\);/;
if (!hook.test(test)) throw new Error("hook");
test = test.replace(hook, "afterEach(cleanup, 180_000);");
const at = test.indexOf("for (const seed of [1, 2, 3, 4])");
if (at < 0) throw new Error("anchor");
const harness =
  test.slice(0, at) +
  `
for (let n = 0; n < Number(process.env.RUNS); n++) {
  const seed = n % 2 === 0 ? 5 : Number(process.env.BASE) + n;
  test("race seed " + seed + " #" + n, () => run(seed, 150, true), 180_000);
}
`;
const hp = join(src, "zz-race.test.ts");
try {
  writeFileSync(join(src, "bridge.ts"), bridge);
  writeFileSync(hp, harness);
  const p = Bun.spawnSync([process.execPath, "test", hp], {
    env: { BASE: "1000", ...process.env, RUNS: runs },
    cwd: join(src, ".."),
  });
  const out = p.stdout.toString() + p.stderr.toString();
  const pass = out.match(/^\s*(\d+) pass/m)?.[1];
  const fail = out.match(/^\s*(\d+) fail/m)?.[1];
  console.log(`RESULT ${which} runs=${runs} pass=${pass} fail=${fail}`);
  if (fail !== "0")
    console.log(
      out
        .split("\n")
        .filter((l) => !/^\(pass\)/.test(l))
        .slice(0, 250)
        .join("\n"),
    );
} finally {
  writeFileSync(join(src, "bridge.ts"), original);
  await Bun.file(hp).delete();
}
