import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { fileName, record } from "../test/conformance";
import { SCRIPTS } from "../test/conformance-scripts";

const DIR = join(import.meta.dir, "../conformance");

// The recordings every adapter replays are what the engine does now: a change to the engine
// that alters them is seen here, and `bun run conformance` writes them again.
test("conformance/ holds what the scripts record today", () => {
  const files = readdirSync(DIR).filter((file) => file.endsWith(".json"));
  expect(files.sort()).toEqual(SCRIPTS.map(fileName).sort());
  for (const script of SCRIPTS) {
    const held = JSON.parse(readFileSync(join(DIR, fileName(script)), "utf8")) as unknown;
    expect({ file: fileName(script), recorded: record(script) }).toEqual({
      file: fileName(script),
      recorded: held as ReturnType<typeof record>,
    });
  }
});
