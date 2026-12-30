// Nothing is skipped, left out or lost without someone having said so (AGENTS.md, "Checks").
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import {
  conditionals,
  hasOnly,
  packages,
  read,
  repositoryFiles,
  ROOT,
  scriptsInCI,
  starts,
  takes,
  testingFiles,
} from "./find.ts";
import floors from "./floors.json";
import { NOT_IN_CI, QUARANTINE, SKIPS } from "./ledger.ts";

const files = repositoryFiles();
const all = packages(files);
const inCI = scriptsInCI();

test("the recordings are at least as many as floors.json says", () => {
  const { about: _, ...least } = floors;
  const lost: string[] = [];
  for (const [dir, count] of Object.entries(least)) {
    const found = readdirSync(join(ROOT, dir)).filter((file) => file.endsWith(".json")).length;
    console.log(`${found} in ${dir}`);
    if (found < count) lost.push(`${dir}: ${found}, not ${count}`);
  }
  expect(lost).toEqual([]);
});

test("every conditional test is in ledger.ts with its reason", () => {
  const found = testingFiles(files).flatMap((file) => {
    const count = conditionals(read(file));
    return count ? [`${count} in ${file}`] : [];
  });
  expect(found.sort()).toEqual(SKIPS.map(({ file, count }) => `${count} in ${file}`).sort());
});

test("no test is run alone", () => {
  expect(testingFiles(files).filter((file) => hasOnly(read(file)))).toEqual([]);
});

test("every test file is run by a script of its package that CI runs, or is in ledger.ts", () => {
  const unrun: string[] = [];
  for (const file of files.filter((path) => /\.(?:test|e2e|live)\.tsx?$/.test(path))) {
    const own = all.find(({ dir }) => file.startsWith(`${dir}/`));
    if (!own) {
      if (!file.startsWith("scripts/")) unrun.push(file);
      continue;
    }
    const { dir, scripts } = own;
    const path = file.slice(dir.length + 1);
    const source = (at: string) => read(`${dir}/${at}`);
    const running = Object.entries(scripts).filter(
      ([, command]) => takes(command, path) || starts(command, path, source),
    );
    // `test` runs with the others'; what it calls runs with it.
    const runs = ([name]: [string, string]) =>
      name === "test" ||
      inCI.has(`${dir} ${name}`) ||
      scripts.test?.includes(`bun run ${name}`) === true;
    if (!running.some(runs)) unrun.push(file);
  }
  expect(unrun.sort()).toEqual(Object.keys(NOT_IN_CI).sort());
});

test("no script passes when it finds no tests", () => {
  const loose = all.flatMap(({ dir, scripts }) =>
    Object.entries(scripts)
      .filter(([, command]) => /--pass-with-no-tests|\|\| true/.test(command))
      .map(([name]) => `${dir} ${name}`),
  );
  expect(loose).toEqual([]);
});

test("no quarantine has run out", () => {
  const today = new Date().toISOString().slice(0, 10);
  const over = QUARANTINE.filter(({ until }) => !/^\d{4}-\d\d-\d\d$/.test(until) || until <= today);
  expect(over.map(({ file, test: name, until }) => `${file}: ${name} (${until})`)).toEqual([]);
  const listed = new Set(SKIPS.map(({ file }) => file));
  expect(QUARANTINE.filter(({ file }) => !listed.has(file))).toEqual([]);
});

test("the checks see what they are for", () => {
  expect(conditionals('describe.skipIf(!library)("x"); test.todo("y"); #[ignore]')).toBe(3);
  expect(hasOnly('test.only("x")')).toBe(true);
  expect(takes("bun test --timeout 9 ./src", "src/a/b.test.ts")).toBe(true);
  expect(takes("bun test ./src", "test/b.test.ts")).toBe(false);
  expect(takes("bun run build && bun test ./e2e/*.e2e.ts", "e2e/a.e2e.ts")).toBe(true);
  expect(takes("bun test --cwd web ./src", "web/src/a.test.ts")).toBe(true);
  expect(takes("bun test", "e2e/a.e2e.ts")).toBe(false);
  const runner = () => 'join(import.meta.dir, "a.test.ts")';
  expect(starts("bun test ./b.test.ts && bun x/run.ts", "x/a.test.ts", runner)).toBe(true);
  expect(starts("bun x/run.ts", "x/other-a.test.ts", runner)).toBe(false);
  expect(starts("bun run x/run.ts", "x/a.test.ts", runner)).toBe(false);
});
