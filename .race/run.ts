// Temporary: bun .race/run.ts <bridge ref|worktree> <runs> [load]
// Runs converge's watcher variant many times and classifies every document the bridge purges.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [ref = "worktree", runs = "50", load = "0"] = process.argv.slice(2);
const src = join(import.meta.dir, "../packages/bridge-fs/src");
const original = readFileSync(join(src, "bridge.ts"), "utf8");
// "old" test: converge.test.ts as it was before this branch.
const test = process.env.OLD_TEST
  ? Bun.spawnSync(["git", "show", "0835e2f7:packages/bridge-fs/src/converge.test.ts"]).stdout.toString()
  : readFileSync(join(src, "converge.test.ts"), "utf8");
let bridge = original;
if (ref !== "worktree") {
  bridge = Bun.spawnSync(["git", "show", `${ref}:packages/bridge-fs/src/bridge.ts`]).stdout.toString();
  if (!bridge) throw new Error("no such ref");
}
const at = "      if (this.pending.has(entry.id)) continue;\n";
if (bridge.split(at).length !== 2) throw new Error("anchor");
bridge = bridge.replace(at, at + "      raceProbe(this.root, entry);\n") + `
import { readdirSync as rd, readFileSync as rf } from "node:fs";
function raceProbe(root: string, entry: Entry) {
  if (!entry.file) return;
  let kind = "lost-elsewhere";
  const look = (dir: string) => {
    for (const d of rd(dir, { withFileTypes: true })) {
      if (d.name.startsWith(".")) continue;
      const p = dir + "/" + d.name;
      if (d.isDirectory()) { look(p); continue; }
      if (!d.name.endsWith(".md")) continue;
      const text = rf(p, "utf8");
      const rel = p.slice(root.length + 1);
      if (rel === filePath(entry.key)) { kind = "still-there"; return; }
      const h = sha256(text);
      if (h === entry.hash || h === entry.seen) kind = "moved-unseen";
      else if (kind === "lost-elsewhere" && entry.lca && text.startsWith(entry.lca)) kind = "edited-and-moved";
    }
  };
  try { look(root); } catch (e) { kind = "probe-error"; }
  console.log("RACE purge " + kind + " fm=" + entry.fmId + " " + entry.key);
}
`;
const traced = (t: string) => t
  .replace('    switch (action) {', '    const trace = (x: string) => log.push(i + " " + action + " " + x + " " + (doc ? doc.id.slice(-6) + "=" + vault.bridge.pathOf(doc.id) : "-"));\n    trace(token);\n    switch (action) {')
  .replace('  const tokens: string[] = [];', '  const tokens: string[] = [];\n  const log: string[] = [];\n  traces.push(log);')
  .replace('async function run(seed', 'const traces: string[][] = [];\nasync function run(seed');
const harness0 = test.slice(0, test.indexOf("for (const seed of [1, 2, 3, 4])")) + `
for (let n = 0; n < Number(process.env.RUNS); n++) {
  const seed = n % 2 === 0 ? 5 : 1000 + n;
  test("race seed " + seed + " #" + n, async () => {
    try { await run(seed, 150, true); } catch (e) { console.log("TRACE #" + n + "\\n  " + traces.at(-1)!.join("\\n  ")); throw e; }
    finally { traces.length = 0; }
  }, 60_000);
}
`;
const harness = traced(harness0);
const hp = join(src, "zz-race.test.ts");
const burners = Array.from({ length: Number(load) }, () => Bun.spawn([process.execPath, "-e", "for(;;);"]));
try {
  writeFileSync(join(src, "bridge.ts"), bridge);
  writeFileSync(hp, harness);
  const p = Bun.spawnSync([process.execPath, "test", hp], { env: { ...process.env, RUNS: runs }, cwd: join(src, "..") });
  const out = p.stdout.toString() + p.stderr.toString();
  writeFileSync(join(import.meta.dir, `out-${ref.replace(/\W/g, "")}-${load}.log`), out);
  const count = (re: RegExp) => { const m = new Map<string, number>(); for (const x of out.matchAll(re)) m.set(x[1]!, (m.get(x[1]!) ?? 0) + 1); return Object.fromEntries(m); };
  console.log(JSON.stringify({ ref, load, runs, pass: out.match(/^\s*(\d+) pass/m)?.[1], fail: out.match(/^\s*(\d+) fail/m)?.[1], purges: count(/RACE purge (\S+ fm=\S+)/g), errors: count(/((?:LydieError|error): [^\n]{0,90})/g) }, null, 1).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID"));
} finally {
  for (const b of burners) b.kill();
  writeFileSync(join(src, "bridge.ts"), original);
  await Bun.file(hp).delete();
}
