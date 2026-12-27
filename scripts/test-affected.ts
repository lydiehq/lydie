// The unit tests of the packages a change touches and of every package depending on them.
// `bun test --changed` stops at a package's edge, so it would miss a store change's effect on a
// plugin. Anything outside the packages runs everything, and main always runs everything.
// The tests in scripts/ read every package's source, so they run with any selection.
//
//   bun scripts/test-affected.ts <base ref>      e.g. origin/main
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

type Workspace = { name: string; dir: string; deps: string[] };

export function workspaces(): Workspace[] {
  const out: Workspace[] = [];
  for (const group of ["packages", "apps", "plugins"]) {
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = `${group}/${entry.name}`;
      let pkg: Record<string, Record<string, string> | string | undefined>;
      try {
        pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
      } catch {
        continue;
      }
      const deps = ["dependencies", "devDependencies", "peerDependencies"].flatMap((field) =>
        Object.keys((pkg[field] as Record<string, string> | undefined) ?? {}),
      );
      out.push({
        name: pkg.name as string,
        dir,
        deps: deps.filter((d) => d.startsWith("@lydie/")),
      });
    }
  }
  return out;
}

// Files no test reads.
const ignored = (file: string) => file.endsWith(".md") || file.startsWith("docs/");

export function affected(changed: readonly string[], all: readonly Workspace[]): string[] | "all" {
  const touched = new Set<string>();
  for (const file of changed) {
    if (ignored(file)) continue;
    const owner = all.find((w) => file.startsWith(`${w.dir}/`));
    if (!owner) return "all";
    touched.add(owner.name);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const w of all) {
      if (!touched.has(w.name) && w.deps.some((d) => touched.has(d))) {
        touched.add(w.name);
        grew = true;
      }
    }
  }
  return [...touched].sort();
}

export function commands(selected: readonly string[] | "all"): string[][] {
  if (selected === "all") return [["bun", "run", "test"]];
  return [
    ["bun", "test", "--timeout", "30000", "./scripts"],
    ["bun", "run", ...selected.map((name) => `--filter=${name}`), "test"],
  ];
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: bun scripts/test-affected.ts <base ref>");
    process.exit(2);
  }
  const diff = Bun.spawnSync(["git", "diff", "--name-only", `${base}...HEAD`], { cwd: root });
  const changed = diff.success
    ? diff.stdout.toString().split("\n").filter(Boolean)
    : (console.warn(`git diff against ${base} failed; running every test`), null);
  const selected = changed ? affected(changed, workspaces()) : "all";
  if (selected !== "all" && selected.length === 0) {
    console.log("No package's tests can be reached by this change.");
    process.exit(0);
  }
  console.log(
    selected === "all"
      ? "Running every test."
      : `Running the tests of: scripts, ${selected.join(", ")}`,
  );
  for (const command of commands(selected)) {
    const run = Bun.spawnSync(command, { cwd: root, stdio: ["inherit", "inherit", "inherit"] });
    if (run.exitCode !== 0) process.exit(run.exitCode ?? 1);
  }
}
