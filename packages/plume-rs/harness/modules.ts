import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Modules } from "./runner";

// A replacement in one of the two packages' own source; `find` must be there exactly `count` times.
export type Edit = {
  file: "model" | "transform";
  find: string;
  replace: string;
  count?: number;
};

// Where ProseMirror does not come back, it gives an error here, the one answer another engine can
// give too. Nothing that ends is changed.
const endless: Edit[] = [
  // The fitter, when it drops the last node of a slice that is open at its end (an atom with
  // content can do it): the empty slice's size is then negative for ever.
  {
    file: "transform",
    find: "while (this.unplaced.size) {",
    replace:
      "while (this.unplaced.size) {\n if (!this.unplaced.content.size) throw new Error('Endless');",
  },
  // Nested repeats of what can be empty take exponential time and memory.
  {
    file: "model",
    find: "result.push(node);\n        for (let i = 0; i < edges.length; i++) {",
    replace:
      "if (result.push(node) > 2000) throw new RangeError('Endless');\n        for (let i = 0; i < edges.length; i++) {",
  },
];

const path = (specifier: string) => Bun.fileURLToPath(import.meta.resolve(specifier));
let root: string | undefined;
let copies = 0;

// ProseMirror's two packages as a copy of their own, with edits.
export async function loadModules(edits: readonly Edit[]): Promise<Modules> {
  if (!root) {
    const made = mkdtempSync(join(tmpdir(), "plume-rs-"));
    process.on("exit", () => rmSync(made, { recursive: true, force: true }));
    root = made;
  }
  const dir = join(root, String(copies++));
  mkdirSync(dir);
  const sources = {
    model: readFileSync(path("prosemirror-model"), "utf8").replace(
      /from 'orderedmap'/,
      `from ${JSON.stringify(path("orderedmap"))}`,
    ),
    transform: readFileSync(path("prosemirror-transform"), "utf8").replace(
      /from 'prosemirror-model'/,
      `from "./model.mjs"`,
    ),
  };
  for (const { file, find, replace, count = 1 } of [...edits, ...endless]) {
    const parts = sources[file].split(find);
    if (parts.length !== count + 1)
      throw new Error(`${parts.length - 1} times in ${file}, not ${count}: ${find}`);
    sources[file] = parts.join(replace);
  }
  writeFileSync(join(dir, "model.mjs"), sources.model);
  writeFileSync(join(dir, "transform.mjs"), sources.transform);
  return {
    model: (await import(join(dir, "model.mjs"))) as Modules["model"],
    transform: (await import(join(dir, "transform.mjs"))) as Modules["transform"],
  };
}
