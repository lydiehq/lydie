// Plume's JavaScript engine as a copy of its own, on the edited copies of ProseMirror `modules.ts`
// makes: with a clock of the case's own and, for planted bugs, edits to its source.
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { copyModules } from "./modules";
import type { Edit } from "./modules";
import { copyShared } from "./shared-modules";
import type { SharedEdits, SharedModules } from "./shared-modules";

export const packages = join(import.meta.dir, "../..");

export type PlumeEdit = { file: string; find: string; replace: string; count?: number };

export type Plume = {
  engine: typeof import("../../plume/src/index");
  definition: typeof import("../../plume/src/definition/schema");
  build: typeof import("../../plume/src/definition/build");
  html: typeof import("../../plume/src/html/index");
  model: typeof import("prosemirror-model");
  transform: typeof import("prosemirror-transform");
  state: typeof import("prosemirror-state");
  // The Yjs binding and the collab host, where they were asked for.
  shared?: SharedModules;
};

const root = (specifier: string) => {
  let dir = dirname(Bun.fileURLToPath(import.meta.resolve(specifier)));
  while (!dir.endsWith(`node_modules/${specifier}`)) dir = dirname(dir);
  return dir;
};

let taken: string | undefined;

// The source as it is when the first copy is made. Someone may be at work on it, and a planted bug in a
// newer version would differ from the reference by more than the bug.
function ownSource(): string {
  if (taken) return taken;
  const source = join(copyModules([]), "source");
  // Another checkout's, to hold the native engine to a version that is not on disk here.
  cpSync(PLUME_SOURCE ?? join(packages, "plume/src"), source, {
    recursive: true,
    filter: (path) => !path.endsWith(".test.ts"),
  });
  return (taken = source);
}

export async function loadPlume(
  edits: readonly PlumeEdit[] = [],
  below: readonly Edit[] = [],
  sharing?: SharedEdits,
): Promise<Plume> {
  const dir = copyModules(below);
  const modules = join(dir, "node_modules");
  mkdirSync(modules);
  for (const name of ["model", "transform", "state", "history", "commands", "schema-list"]) {
    const own = join(modules, `prosemirror-${name}`);
    mkdirSync(own);
    writeFileSync(
      join(own, "package.json"),
      JSON.stringify({ name: `prosemirror-${name}`, type: "module", exports: "./index.js" }),
    );
    writeFileSync(
      join(own, "index.js"),
      `export * from ${JSON.stringify(join(dir, `${name}.mjs`))};`,
    );
  }
  symlinkSync(root("zod"), join(modules, "zod"));
  const source = join(dir, "src");
  cpSync(ownSource(), source, { recursive: true });
  for (const { file, find, replace, count = 1 } of edits) {
    const path = join(source, file);
    const parts = readFileSync(path, "utf8").split(find);
    if (parts.length !== count + 1)
      throw new Error(`${parts.length - 1} times in ${file}, not ${count}: ${find}`);
    writeFileSync(path, parts.join(replace));
  }
  const load = async (path: string): Promise<unknown> => await import(join(dir, path));
  return {
    engine: (await load("src/index.ts")) as Plume["engine"],
    definition: (await load("src/definition/schema.ts")) as Plume["definition"],
    build: (await load("src/definition/build.ts")) as Plume["build"],
    html: (await load("src/html/index.ts")) as Plume["html"],
    model: (await load("model.mjs")) as Plume["model"],
    transform: (await load("transform.mjs")) as Plume["transform"],
    state: (await load("state.mjs")) as Plume["state"],
    ...(sharing ? { shared: await copyShared(dir, sharing) } : {}),
  };
}

const { PLUME_SOURCE } = process.env;
const read = (path: string) =>
  readFileSync(join(PLUME_SOURCE ? join(PLUME_SOURCE, "../..") : packages, path), "utf8");

type Chained = { do: string };
type Shape = {
  blocks: { [name: string]: { style?: { table?: string } } };
  keys: { key: string; do: Chained[] }[];
  paste: string[];
};

// The grids' own steps and paste taken out again and each table one object, as `lydieDefinition` has
// it without `tables: "grid"`.
function withoutGrid(text: string): string {
  const definition = JSON.parse(text) as Shape;
  const { blocks } = definition;
  for (const name in blocks) {
    const part = blocks[name]!.style?.table;
    if (part === "grid")
      blocks[name] = {
        tier: "atom",
        view: { builtin: "table" },
        label: "Table",
        on: { editCell: { do: "editCell" } },
      } as never;
    else if (part) delete blocks[name];
  }
  const own =
    /^(nextCell|previousCell|lineBreakInCell|enterCells|deleteCells|arrowInTable|selectCells)$/;
  for (const key of definition.keys) key.do = key.do.filter((step) => !own.test(step.do));
  definition.keys = definition.keys.filter((key) => key.do.length);
  definition.paste = definition.paste.filter((name) => name !== "cells");
  return JSON.stringify(definition);
}

// The rule for links without `autolink`, which no definition here has any more.
function linkedByRule(text: string): string {
  const definition = JSON.parse(text) as { rules: { kind: string; match: string }[] };
  const rule = definition.rules.find(({ kind }) => kind === "autolink")!;
  rule.kind = "link";
  rule.match = "(?:^|\\s)((?:https?:\\/\\/|www\\.)[^\\s]+?)[.,;:!?)\\]'\"]*\\s$";
  return JSON.stringify(definition);
}

// With a mark that can be on a text several times, as comments are, and attributes of any JSON.
function commented(text: string): string {
  const definition = JSON.parse(text) as {
    schema: { nodes: { name: string; attrs?: object }[]; marks: object[] };
  };
  definition.schema.marks.push({
    name: "comment",
    excludes: "",
    inclusive: false,
    attrs: { id: { default: null }, data: { default: null } },
  });
  const paragraph = definition.schema.nodes.find(({ name }) => name === "paragraph")!;
  paragraph.attrs = { ...paragraph.attrs, data: { default: null }, tags: { default: [] } };
  return JSON.stringify(definition);
}

const lydie = read("plume-lydie/definitions/lydie.json");
const hosted = read("plume-lydie/definitions/hosted.json");
export const definitionTexts: { [name: string]: string } = {
  standard: read("plume/definitions/standard.json"),
  lydie,
  "lydie linked": linkedByRule(lydie),
  hosted,
  "hosted objects": withoutGrid(hosted),
  "hosted commented": commented(hosted),
};
