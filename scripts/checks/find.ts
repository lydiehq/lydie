// What in the repository's tests is conditional or run by nothing.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ROOT = join(import.meta.dir, "../..");

const run = (...args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd: ROOT })
    .stdout.toString()
    .split("\0")
    .filter(Boolean);

export function repositoryFiles(): string[] {
  const gone = new Set(run("ls-files", "-z", "--deleted"));
  const all = run("ls-files", "-z", "--cached", "--others", "--exclude-standard");
  return [...new Set(all)].filter((file) => !gone.has(file)).sort();
}

export const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

const TESTING = /\.(?:test|e2e|live)\.tsx?$|\/(?:test|e2e|UITests|tests)\/|\.rs$/;
const CONDITIONAL =
  /\b(?:test|it|describe)\.(?:skip|todo|skipIf|todoIf|if|failing|failingIf)\b|\bXCTSkip\w*\(|#\[ignore/g;
const ONLY = /\b(?:test|it|describe)\.only\b/;

export const conditionals = (text: string) => text.match(CONDITIONAL)?.length ?? 0;
export const hasOnly = (text: string) => ONLY.test(text);
export const testingFiles = (files: readonly string[]) =>
  files.filter((file) => TESTING.test(file) && !file.startsWith("scripts/checks/"));

type Scripts = Record<string, string>;
type Package = { dir: string; name: string; scripts: Scripts };

export function packages(files: readonly string[]): Package[] {
  return files
    .filter((file) => /^(?:packages|apps|plugins)\/[^/]+\/package\.json$/.test(file))
    .map((file) => {
      const { name, scripts = {} } = JSON.parse(read(file)) as { name: string; scripts?: Scripts };
      return { dir: dirname(file), name, scripts };
    });
}

// Whether a `bun test` in `command` takes `file`, a path from the package's folder.
export function takes(command: string, file: string): boolean {
  return command.split(/&&|;/).some((part) => {
    const words = part.trim().split(/\s+/);
    const at = words.findIndex((word, i) => word === "bun" && words[i + 1] === "test");
    if (at < 0) return false;
    let from = "";
    const paths: string[] = [];
    for (let i = at + 2; i < words.length; i++) {
      const word = words[i]!;
      if (word === "--cwd") from = `${words[++i]!.replace(/^\.\//, "")}/`;
      else if (/^(?:--timeout|-t|--bail)$/.test(word)) i++;
      else if (!word.startsWith("-")) paths.push(from + word.replace(/^\.\//, ""));
    }
    if (!file.startsWith(from)) return false;
    // Without a path it finds what is named .test itself.
    if (!paths.length) return /\.test\.tsx?$/.test(file);
    return paths.some((path) =>
      path.includes("*")
        ? new Bun.Glob(path).match(file)
        : file === path || (file.startsWith(`${path}/`) && /\.test\.tsx?$/.test(file)),
    );
  });
}

// Whether `command` runs a file of its package that starts `file` itself: `bun harness/x.ts`, which names it.
export function starts(command: string, file: string, source: (path: string) => string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return [...command.matchAll(/(?:^|&&|;)\s*bun (?!test\b|run\b)(\S+\.ts)\b/g)].some(([, path]) =>
    source(path!).includes(`"${name}"`),
  );
}

type Step = { run?: string; "working-directory"?: string };
type Workflow = { jobs: Record<string, { steps?: Step[] }> };

// The package scripts the workflows run, as "packages/plume-web test:e2e".
export function scriptsInCI(): Set<string> {
  const dir = join(ROOT, ".github/workflows");
  const found = new Set<string>();
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".yml"))) {
    const { jobs } = Bun.YAML.parse(readFileSync(join(dir, name), "utf8")) as Workflow;
    for (const { steps = [] } of Object.values(jobs))
      for (const { run: command = "", "working-directory": at = "." } of steps)
        for (const [, script] of command.matchAll(/\bbun run (?:--\S+ )*([\w:.-]+)/g))
          found.add(`${at} ${script}`);
  }
  return found;
}
