// Fails when a tracked file in this public repository names the private hosted core: its packages
// and repository, its server's host name, paths into its tree, or someone's home folder.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type Finding = { file: string; line: number; rule: string; text: string };

const RULES: { rule: string; pattern: RegExp }[] = [
  { rule: "private package or repository", pattern: /lydie-core/g },
  { rule: "private host", pattern: /(?<![\w.-])core\.lydie\.co\b/g },
  {
    rule: "private source path",
    pattern: /(?<![\w.-])(?:services\/(?:api|collab|workers)|infra\/(?:config|index\.ts))\b/g,
  },
  { rule: "home folder", pattern: /(?<![\w.-])\/(?:Users|home)\/([^\s/"'`]+)\//g },
];

// Made-up people in examples and tests.
const PLACEHOLDER_USERS = new Set(["a", "me", "maya", "x"]);

// Files that have to name what they guard against.
const ALLOWED: Record<string, readonly string[]> = {
  "scripts/check-boundaries.ts": ["private package or repository"],
  "scripts/check-boundaries.test.ts": ["private package or repository", "private source path"],
  "scripts/check-private.ts": [
    "private package or repository",
    "private host",
    "private source path",
  ],
  "scripts/check-private.test.ts": [
    "private package or repository",
    "private host",
    "private source path",
    "home folder",
  ],
};

export function findPrivate(file: string, text: string): Finding[] {
  const allowed = ALLOWED[file] ?? [];
  const findings: Finding[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    for (const { rule, pattern } of RULES) {
      if (allowed.includes(rule)) continue;
      for (const match of line.matchAll(pattern)) {
        if (rule === "home folder" && PLACEHOLDER_USERS.has(match[1] ?? "")) continue;
        findings.push({ file, line: index + 1, rule, text: line.trim().slice(0, 160) });
      }
    }
  }
  return findings;
}

function trackedFiles(root: string): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (result.exitCode !== 0) throw new Error(`git ls-files failed: ${result.stderr.toString()}`);
  return result.stdout.toString().split("\0").filter(Boolean);
}

export function checkRepository(root: string): Finding[] {
  const findings: Finding[] = [];
  for (const file of trackedFiles(root)) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(root, file));
    } catch {
      continue;
    }
    if (bytes.subarray(0, 8000).includes(0)) continue;
    findings.push(...findPrivate(file, bytes.toString("utf8")));
  }
  return findings;
}

if (import.meta.main) {
  const findings = checkRepository(resolve(import.meta.dir, ".."));
  if (findings.length === 0) {
    console.log("Nothing private in tracked files.");
  } else {
    console.error(`Found ${findings.length} reference(s) to private code or a home folder:\n`);
    for (const f of findings) console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.text}`);
    console.error("\nAllowed exceptions are in client/scripts/check-private.ts.");
    process.exit(1);
  }
}
