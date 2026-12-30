import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { edited } from "./edits";
import type { Modules } from "./runner";
import { remove, temporary } from "./temporary";

type Package = "model" | "transform" | "state" | "history" | "commands" | "schema-list";

// A replacement in one of the packages' own source; `find` must be there exactly `count` times.
export type Edit = {
  file: Package;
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
  // Transactions read the clock here, so that a case can have its own.
  {
    file: "state",
    find: "this.time = Date.now();",
    replace: "this.time = (globalThis.plumeNow ?? Date.now)();",
  },
];

const packages: Package[] = ["model", "transform", "state", "history", "commands", "schema-list"];

const path = (specifier: string) => Bun.fileURLToPath(import.meta.resolve(specifier));
let root: string | undefined;
let copies = 0;

// ProseMirror's packages as a copy of their own, with edits.
export function copyModules(edits: readonly Edit[]): string {
  root ??= temporary("rs");
  const dir = join(root, String(copies++));
  mkdirSync(dir);
  const sources = {} as Record<Package, string>;
  for (const name of packages) {
    sources[name] = readFileSync(path(`prosemirror-${name}`), "utf8")
      .replace(
        /from '(orderedmap|rope-sequence)'/g,
        (_, other: string) => `from ${JSON.stringify(path(other))}`,
      )
      .replace(/from 'prosemirror-([a-z-]+)'/g, (_, other: string) => `from "./${other}.mjs"`);
  }
  for (const edit of [...edits, ...endless])
    sources[edit.file] = edited(sources[edit.file], edit, edit.file);
  for (const name of packages) writeFileSync(join(dir, `${name}.mjs`), sources[name]);
  return dir;
}

export async function loadModules(edits: readonly Edit[]): Promise<Modules> {
  const dir = copyModules(edits);
  const load = async (name: Package): Promise<unknown> => await import(join(dir, `${name}.mjs`));
  const loaded: Modules = {
    model: (await load("model")) as Modules["model"],
    transform: (await load("transform")) as Modules["transform"],
    state: (await load("state")) as Modules["state"],
    history: (await load("history")) as Modules["history"],
    commands: (await load("commands")) as Modules["commands"],
    lists: (await load("schema-list")) as Modules["lists"],
  };
  // Nothing reads the files again, and a gate's hundreds of copies are too many for the last hook's five seconds.
  remove(dir);
  return loaded;
}
