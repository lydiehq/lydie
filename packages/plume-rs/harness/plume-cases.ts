import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PlumeCase } from "./intents";

export const plumeCasesDir = join(import.meta.dir, "../plume-cases");

// Work on a document that is kept: `bun test` runs it through both engines.
export type PlumeCaseFile = { about: string; case: PlumeCase };

export function writePlumeCase(name: string, about: string, test: PlumeCase): string {
  mkdirSync(plumeCasesDir, { recursive: true });
  const path = join(plumeCasesDir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify({ about, case: test }, null, 1)}\n`);
  Bun.spawnSync([process.execPath, "fmt", path]);
  return path;
}

export function readPlumeCases(): ({ name: string } & PlumeCaseFile)[] {
  const files = readdirSync(plumeCasesDir).filter((name) => name.endsWith(".json"));
  return files.sort().map((name) => ({
    name,
    ...(JSON.parse(readFileSync(join(plumeCasesDir, name), "utf8")) as PlumeCaseFile),
  }));
}
