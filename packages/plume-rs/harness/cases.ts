import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Failing } from "./compare";
import { jsEngine, prosemirror, runCase } from "./engine";

export const casesDir = join(import.meta.dir, "../cases");

// A case kept for ever: `cargo test` and `bun test` both replay it.
export type CaseFile = {
  about: string;
  schema: Failing["schema"];
  input: { doc: Failing["doc"]; ops: Failing["ops"] };
  // What ProseMirror answers.
  expected: unknown;
};

export function writeCase(name: string, about: string, { schema, doc, ops }: Failing): string {
  const input = { doc, ops };
  const reference = jsEngine("prosemirror", prosemirror);
  const expected = runCase(reference, JSON.stringify(schema), JSON.stringify(input));
  const file: CaseFile = { about, schema, input, expected: JSON.parse(expected) };
  mkdirSync(casesDir, { recursive: true });
  const path = join(casesDir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(file, null, 1)}\n`);
  Bun.spawnSync([process.execPath, "fmt", path]);
  return path;
}

// A .json file is one case, a .jsonl file one on every line.
export function readCases(): { name: string; case: CaseFile }[] {
  return readdirSync(casesDir)
    .filter((name) => /\.jsonl?$/.test(name))
    .sort()
    .flatMap((name) => {
      const text = readFileSync(join(casesDir, name), "utf8");
      if (name.endsWith(".json")) return [{ name, case: JSON.parse(text) as CaseFile }];
      const lines = text.trimEnd().split("\n");
      return lines.map((line, i) => ({
        name: `${name}:${i + 1}`,
        case: JSON.parse(line) as CaseFile,
      }));
    });
}
