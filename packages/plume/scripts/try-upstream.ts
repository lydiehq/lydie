// `bun run upstream:try [library...] [--cases 3000] [--out report.json]`: puts each newer release of
// ProseMirror's and Yjs's packages in a copy of Plume and runs the tests, the recordings and the Rust
// engine's comparison there. What is then different must be in upstream/ledger.json, as accepted (with
// the reason) or to be fixed: exits 1 for one that is in neither. Asks the network; installs nothing.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { newest, pinned, registryOf } from "./releases";
import type { Registry } from "./releases";
import { refresh } from "./y-tiptap-tests";

type Entry = { library: string; version: string; difference: string; reason: string };
type Hold = { library: string; through: string; reason: string };
type Ledger = { about: string; held: Hold[]; accepted: Entry[]; toFix: Entry[] };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { cases: { type: "string", default: "3000" }, out: { type: "string" } },
});

const packages = join(import.meta.dir, "../..");
const modules = join(packages, "../node_modules");
const COPIED = [
  "plume",
  "plume-web",
  "plume-yjs",
  "plume-lydie",
  "plume-rs",
  "markdown",
  // Its guard on shared pages is in the rooms.
  "editor",
];
// Real copies, so that each finds the others beside it and not the ones installed here.
const LIBRARY = /^(?:prosemirror-|yjs$|lib0$|y-|rope-sequence$|orderedmap$|@tiptap\/)/;

const library = process.env.CARGO_TARGET_DIR ?? join(packages, "plume-rs/target");
if (!["release", "debug"].some((dir) => existsSync(join(library, dir))))
  throw new Error(`No engine in ${library}: run \`cargo build --release\` in plume-rs first`);

function installed(): string[] {
  return readdirSync(modules).flatMap((name) =>
    name.startsWith("@")
      ? readdirSync(join(modules, name)).map((own) => `${name}/${own}`)
      : name.startsWith(".")
        ? []
        : [name],
  );
}

function copy(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plume-upstream-")));
  for (const name of COPIED) {
    cpSync(join(packages, name), join(root, "packages", name), {
      recursive: true,
      filter: (path) => !/\/(?:target|node_modules|native\/ios|mutants\.out|\.cache)$/.test(path),
    });
  }
  for (const file of ["package.json", "bunfig.toml", "tsconfig.base.json"])
    cpSync(join(packages, "..", file), join(root, file));
  for (const name of installed()) {
    const to = join(root, "node_modules", name);
    mkdirSync(dirname(to), { recursive: true });
    if (name.startsWith("@lydie/")) {
      const own = name.slice("@lydie/".length);
      if (COPIED.includes(own)) symlinkSync(join(root, "packages", own), to);
    } else if (LIBRARY.test(name)) cpSync(join(modules, name), to, { recursive: true });
    else symlinkSync(realpathSync(join(modules, name)), to);
  }
  return root;
}

async function put(root: string, name: string, registry: Registry, version: string) {
  const { tarball, integrity } = registry.versions[version]!.dist;
  const bytes = await (await fetch(tarball)).arrayBuffer();
  const [algorithm, expected] = integrity.split(/-(.*)/s) as [string, string];
  const own = new Bun.CryptoHasher(algorithm as "sha512").update(bytes).digest("base64");
  if (own !== expected) throw new Error(`${name} ${version} is not what the registry says it is`);
  const to = join(root, "node_modules", name);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const file = join(root, "release.tgz");
  writeFileSync(file, new Uint8Array(bytes));
  const { exitCode } = Bun.spawnSync(["tar", "-xzf", file, "--strip-components=1", "-C", to]);
  if (exitCode !== 0) throw new Error(`${name} ${version} could not be unpacked`);
}

const run = (cwd: string, ...args: string[]) => {
  const child = Bun.spawnSync([process.execPath, ...args], {
    cwd,
    env: { ...process.env, CARGO_TARGET_DIR: library },
    timeout: 600_000,
  });
  return { ok: child.exitCode === 0, out: child.stdout.toString(), error: child.stderr.toString() };
};

// What differs in the copy, in words that stay the same from run to run.
function differences(root: string): string[] {
  const found: string[] = [];
  const at = (name: string) => join(root, "packages", name);
  for (const name of ["plume", "plume-lydie"]) {
    const { ok, out, error } = run(at(name), "scripts/conformance.ts", "--differing");
    if (!ok) found.push(`${name}: the recordings cannot be made (${firstError(error)})`);
    else
      for (const recording of JSON.parse(out) as string[])
        found.push(`${name}: recording "${recording}"`);
  }
  for (const name of ["plume", "plume-yjs", "plume-web", "plume-lydie", "plume-rs"]) {
    const { ok, error, out } = run(at(name), "run", "test");
    const failed = [...`${error}\n${out}`.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+ms\])?$/gm)];
    for (const [, test] of failed) found.push(`${name}: test "${test}"`);
    if (!ok && !failed.length) found.push(`${name}: the tests do not run (${firstError(error)})`);
  }
  const rs = at("plume-rs");
  const cases = Number(values.cases);
  const some = String(Math.ceil(cases / 10));
  const twice = ["--workers", "2", "--cases"];
  // ProseMirror itself, then Plume on it and pages in Yjs, against the Rust engine; then people with the
  // web editor (`@tiptap/y-tiptap`) and both engines, who have to end with one page.
  for (const [what, script, dir, ...args] of [
    ["cases", "harness/fuzz.ts", "cases", ...twice, String(cases)],
    ["plume-cases", "harness/fuzz-plume.ts", "plume-cases", ...twice, some],
    ["shared pages", "harness/fuzz-plume.ts", "plume-cases", "--shared", ...twice, some],
    ["rooms", "harness/fuzz-rooms.ts", "room-cases", "--real", "--rooms", String(cases)],
  ] as const) {
    const before = new Set(readdirSync(join(rs, dir)));
    const fuzz = run(rs, script, "--seed", "1", ...args);
    const made = readdirSync(join(rs, dir)).filter((file) => !before.has(file));
    for (const file of made)
      found.push(`plume-rs: ${what}: ${file.replace(/-\d+\.json$/, "")} answers otherwise`);
    if (!fuzz.ok && !made.length)
      found.push(`plume-rs: ${what}: does not run (${firstError(fuzz.error)})`);
  }
  return [...new Set(found)].sort();
}

const firstError = (text: string) =>
  (/^\s*(?:\w*[Ee]rror): .*$/m.exec(text)?.[0] ?? "no message").trim().slice(0, 160);

const ledgerFile = join(import.meta.dir, "../upstream/ledger.json");
const { held, accepted, toFix } = JSON.parse(readFileSync(ledgerFile, "utf8")) as Ledger;
const pins = await pinned();
const registries = new Map<string, Registry>();
for (const name of pins.keys()) registries.set(name, await registryOf(name));
const behind = [...pins].flatMap(([name, version]) => {
  const latest = newest(registries.get(name)!);
  if (latest === version || (positionals.length && !positionals.includes(name))) return [];
  if (!latest) console.log(`${name}: a release of the last three days, tried when it is older`);
  const hold = held.find(({ library }) => library === name);
  if (latest && hold && Bun.semver.order(latest, hold.through) <= 0) {
    console.log(`${name} ${latest}: held at ${version}: ${hold.reason}`);
    return [];
  }
  return latest ? [{ name, version, latest }] : [];
});

const report: (Entry & { list: "accepted" | "to fix" | "NEW" })[] = [];
const tryOut = async (label: string, version: string, bumped: string[]) => {
  const root = copy();
  try {
    // With what the release itself needs of the others.
    const all = new Set(bumped);
    for (const name of all) {
      const { versions } = registries.get(name)!;
      const needs = versions[newest(registries.get(name)!)!]!.dependencies ?? {};
      for (const [other, range] of Object.entries(needs))
        if (pins.has(other) && !Bun.semver.satisfies(pins.get(other)!, range)) all.add(other);
    }
    for (const name of all)
      await put(root, name, registries.get(name)!, newest(registries.get(name)!)!);
    // Its own tests go with its source.
    const own = "@tiptap/y-tiptap";
    if (all.has(own)) {
      const latest = newest(registries.get(own)!)!;
      const { taken } = await refresh(root, latest);
      console.log(`${taken.length} files of ${own}'s own tests, at ${latest}`);
    }
    const extra = [...all].filter((name) => !bumped.includes(name));
    const found = differences(root);
    console.log(
      `${label} ${version}${extra.length ? ` (with ${extra.join(", ")})` : ""}: ` +
        (found.length ? `${found.length} differences` : "nothing is different"),
    );
    for (const difference of found) {
      const is = (entry: Entry) =>
        entry.library === label && entry.version === version && entry.difference === difference;
      const known = accepted.find(is) ?? toFix.find(is);
      const list = accepted.some(is) ? "accepted" : known ? "to fix" : "NEW";
      report.push({ library: label, version, difference, reason: known?.reason ?? "", list });
      console.log(`  ${list}: ${difference}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

// The copy as it is must pass, or nothing said about a release means anything.
if (behind.length) {
  const plain = copy();
  try {
    const broken = differences(plain);
    if (broken.length) throw new Error(`Different without any release:\n  ${broken.join("\n  ")}`);
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
}
for (const { name, version, latest } of behind) {
  console.log(`\n${name} ${version} → ${latest}`);
  await tryOut(name, latest, [name]);
}
if (values.out) writeFileSync(values.out, `${JSON.stringify(report, null, 1)}\n`);
const unknown = report.filter(({ list }) => list === "NEW").length;
console.log(
  `\n${behind.length} releases tried, ${report.length} differences, ${unknown} in neither list of upstream/ledger.json`,
);
process.exit(unknown ? 1 : 0);
