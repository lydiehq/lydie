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
const harness = traced(harness0)
  .replace("afterEach(cleanup);", `afterEach(async () => {
  const t = performance.now();
  for (const v of opened.splice(0)) {
    const b = performance.now(); await v.bridge.close(); const c = performance.now(); await v.close(); const d = performance.now();
    console.log("CLOSE bridge=" + Math.round(c - b) + " rest=" + Math.round(d - c));
  }
  const r = performance.now(); await cleanup();
  console.log("HOOK total=" + Math.round(performance.now() - t) + " remove=" + Math.round(performance.now() - r) + " at=" + new Date().toISOString());
}, 120_000);
const opened: Vault[] = [];`)
  .replace("  const ws = vault.workspaceId;", "  opened.push(vault);\n  const ws = vault.workspaceId;");
if (!harness.includes("opened.push(vault)") || !harness.includes("HOOK total")) throw new Error("hook anchor");
const hp = join(src, "zz-race.test.ts");
// Another process that only writes small files: what it waits for is the machine, not the bridge.
const stallLog = join(import.meta.dir, "stalls.log");
const watchdog = Bun.spawn([process.execPath, "-e", `
const fs = require("fs"), path = require("path"), os = require("os");
const d = fs.mkdtempSync(path.join(os.tmpdir(), "race-stall-"));
for (;;) { const t = Date.now(); const f = path.join(d, "a"); const h = fs.openSync(f, "w"); fs.writeSync(h, "x"); fs.fsyncSync(h); fs.closeSync(h); fs.renameSync(f, path.join(d, "b"));
const ms = Date.now() - t; if (ms > 1000) fs.appendFileSync(process.argv[1], "STALL " + ms + " until=" + new Date().toISOString() + "\\n"); await Bun.sleep(50); }
`, stallLog]);
const burners = Array.from({ length: Number(load) }, () => Bun.spawn([process.execPath, "-e", "for(;;);"]));
try {
  writeFileSync(join(src, "bridge.ts"), bridge);
  writeFileSync(hp, harness);
  const p = Bun.spawnSync([process.execPath, "test", hp], { env: { ...process.env, RUNS: runs }, cwd: join(src, "..") });
  const out = p.stdout.toString() + p.stderr.toString();
  writeFileSync(join(import.meta.dir, `out-${ref.replace(/\W/g, "")}-${load}.log`), out);
  const count = (re: RegExp) => { const m = new Map<string, number>(); for (const x of out.matchAll(re)) m.set(x[1]!, (m.get(x[1]!) ?? 0) + 1); return Object.fromEntries(m); };
  const hooks = [...out.matchAll(/HOOK total=(\d+)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const bridgeClose = [...out.matchAll(/CLOSE bridge=(\d+)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const times = [...out.matchAll(/^\(pass\) race.*\[([\d.]+)ms\]/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const stalls = await Bun.file(stallLog).exists() ? await Bun.file(stallLog).text() : "";
  console.log("SUMMARY " + ref + " hooks median=" + hooks[hooks.length >> 1] + " over5s=" + hooks.filter((h) => h > 5000).length + " max=" + hooks.at(-1) + " | bridge.close median=" + bridgeClose[bridgeClose.length >> 1] + " max=" + bridgeClose.at(-1) + " | run median=" + times[times.length >> 1] + " max=" + times.at(-1) + " | stalls so far=" + stalls.split("\n").filter(Boolean).length);
  for (const m of out.matchAll(/CLOSE (.*)\nHOOK (total=(\d+).*)/g)) if (Number(m[3]) > 3000) console.log("SLOWHOOK " + m[1] + " " + m[2]);
  console.log(stalls);
  console.log(JSON.stringify({ ref, load, runs, pass: out.match(/^\s*(\d+) pass/m)?.[1], fail: out.match(/^\s*(\d+) fail/m)?.[1], purges: count(/RACE purge (\S+ fm=\S+)/g), errors: count(/((?:LydieError|error): [^\n]{0,90})/g) }, null, 1).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID"));
} finally {
  watchdog.kill();
  for (const b of burners) b.kill();
  writeFileSync(join(src, "bridge.ts"), original);
  await Bun.file(hp).delete();
}
