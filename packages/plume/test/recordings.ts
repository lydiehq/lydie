import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { fileName, record } from "./conformance";
import type { AuthoredScript, Suite } from "./conformance";

// The recordings every adapter replays are what the engine does now: a change to the engine that
// alters them is seen here, and `bun run conformance` writes them again.
export function expectRecordings(suite: Suite, scripts: readonly AuthoredScript[], dir: string) {
  const files = readdirSync(dir).filter((file) => file.endsWith(".json"));
  expect(files.length, `recordings in ${dir}`).toBeGreaterThan(0);
  expect(files.sort()).toEqual(scripts.map(fileName).sort());
  for (const script of scripts) {
    const file = fileName(script);
    const held = JSON.parse(readFileSync(join(dir, file), "utf8")) as ReturnType<typeof record>;
    expect({ file, recorded: record(suite, script) }).toEqual({ file, recorded: held });
  }
  console.log(`${files.length} recordings recorded again`);
}
