import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { KNOWN } from "./known.ts";

type Played = { kinds: string[]; detail: string };
type Result = Played & { name: string; otherwise: Played };

// In a process of its own: a simulation replaces the clock and the timers of the one it runs in.
const cli = Bun.spawnSync([process.execPath, join(import.meta.dir, "cli.ts"), "--found"]);
const results = cli.stdout
  .toString()
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Result);
const names = readdirSync(join(import.meta.dir, "found")).map((file) =>
  file.replace(/\.json$/, ""),
);

test("every plan was played", () => {
  expect(cli.stderr.toString()).toBe("");
  expect(results.map(({ name }) => name)).toEqual(names.sort());
  expect(Object.keys(KNOWN).filter((name) => !names.includes(name))).toEqual([]);
});

test.each(names)("%s", (name) => {
  const { kinds, detail, otherwise } = results.find((result) => result.name === name)!;
  const known = KNOWN[name];
  if (!known) return expect(detail).toBe("");
  // Nothing: it is fixed, and leaves known.ts. Something else as well: that is new.
  expect(kinds).toEqual([known.kind]);
  // The same with this version's editors.
  expect(otherwise.detail).toBe("");
});
