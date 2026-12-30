import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { commitComplete, isComplete } from "./commit-complete.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Two packages: `app` uses `lib` through its index, which hands on what `parts.ts` has.
function repository() {
  const root = mkdtempSync(join(tmpdir(), "lydie-commit-"));
  roots.push(root);
  const git = (...args: string[]) => {
    const { exitCode, stderr } = Bun.spawnSync(["git", ...args], { cwd: root });
    if (exitCode !== 0) throw new Error(stderr.toString());
  };
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };
  write({
    "package.json": "{}",
    "packages/lib/package.json": JSON.stringify({
      name: "@lydie/lib",
      exports: { ".": "./src/index.ts", "./*": "./src/*.ts" },
    }),
    "packages/lib/src/index.ts": 'export * from "./parts.ts";\n',
    "packages/lib/src/parts.ts": "export const part = 1;\n",
    "packages/lib/src/extra.ts": "export const extra = 1;\n",
    "packages/app/package.json": JSON.stringify({ name: "@lydie/app" }),
    "packages/app/src/main.ts": 'import { part } from "@lydie/lib";\n',
  });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "start");
  return { root, git, write };
}

test("a new file beside what is committed is told, whether it is imported or not", () => {
  const { root, write } = repository();
  write({
    "packages/app/src/main.ts": 'import type { Row } from "./row";\n',
    "packages/app/src/row.ts": "export type Row = string;\n",
    "packages/app/test/case.json": "{}",
  });
  const found = commitComplete(root, ["packages/app/src/main.ts"]);
  expect(found.siblings).toEqual(["packages/app/src/row.ts", "packages/app/test/case.json"]);
  expect(found.imports).toEqual([
    { from: "packages/app/src/main.ts", to: "packages/app/src/row.ts" },
  ]);
  expect(isComplete(found)).toBe(false);
  expect(isComplete(commitComplete(root, ["packages/app/"]))).toBe(true);
});

test("a change of another package is told when the commit imports it, also through an index", () => {
  const { root, write } = repository();
  write({
    "packages/lib/src/parts.ts": "export const part = 2, more = 3;\n",
    "packages/app/src/main.ts": 'import { more } from "@lydie/lib";\n',
  });
  const found = commitComplete(root, ["packages/app"]);
  expect(found.imports).toEqual([
    { from: "packages/app/src/main.ts", to: "packages/lib/src/parts.ts" },
  ]);
  expect(isComplete(found)).toBe(false);

  // An index hands on every file; only the one with the name counts.
  write({
    "packages/lib/src/index.ts": 'export * from "./parts.ts";\nexport * from "./extra.ts";\n',
    "packages/app/src/main.ts": 'import { extra } from "@lydie/lib";\n',
  });
  expect(commitComplete(root, ["packages/app"]).imports).toEqual([
    { from: "packages/app/src/main.ts", to: "packages/lib/src/index.ts" },
  ]);
});

test("the other way round, what uses the commit is named without failing it", () => {
  const { root, write } = repository();
  write({
    "packages/lib/src/parts.ts": "export const part = 2;\n",
    "packages/app/src/main.ts": 'import { part } from "@lydie/lib";\npart + 1;\n',
  });
  const found = commitComplete(root, ["packages/lib"]);
  expect(found.users).toEqual([
    { from: "packages/app/src/main.ts", to: "packages/lib/src/parts.ts" },
  ]);
  expect(isComplete(found)).toBe(true);
});

test("a file taken away is told when the commit still imports it", () => {
  const { root, write } = repository();
  rmSync(join(root, "packages/lib/src/extra.ts"));
  write({ "packages/app/src/main.ts": 'import { extra } from "@lydie/lib/extra";\n' });
  expect(commitComplete(root, ["packages/app"]).imports).toEqual([
    { from: "packages/app/src/main.ts", to: "packages/lib/src/extra.ts" },
  ]);
});

test("a package on its way out is one still: its other files are told, and not the root's", () => {
  const { root, write } = repository();
  rmSync(join(root, "packages/app"), { recursive: true });
  write({ "notes.md": "" });
  const found = commitComplete(root, ["packages/app/package.json"]);
  expect(found.siblings).toEqual(["packages/app/src/main.ts"]);
});

test("without paths it is what is staged, as it was staged", () => {
  const { root, git, write } = repository();
  write({ "packages/app/src/main.ts": "export {};\n" });
  git("add", "packages/app/src/main.ts");
  expect(isComplete(commitComplete(root, []))).toBe(true);
  write({ "packages/app/src/main.ts": "export const later = 1;\n" });
  const found = commitComplete(root, []);
  expect(found.halfStaged).toEqual(["packages/app/src/main.ts"]);
  expect(isComplete(found)).toBe(false);
});

test("a path without a change is an error, not an empty commit that is complete", () => {
  const { root, write } = repository();
  write({ "packages/app/src/main.ts": "export {};\n" });
  const found = commitComplete(root, ["packages/app", "packages/ap"]);
  expect(found.nothing).toEqual(["packages/ap"]);
  expect(isComplete(found)).toBe(false);
});
