// bun bundle.ts <folder> [--shipped]: the scripts the app loads, the core and the editor's engine, without
// those of the tests when shipped.
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

import type { BunPlugin } from "bun";

const outdir = process.argv[2]!;
const store = join(import.meta.dir, "js/replay-store.ts");
const ENGINES: Record<string, string> = {
  "editor-local": "../../packages/host/src/engine/plume.ts",
  "editor-hosted": "../../packages/host/src/engine/plume-hosted.ts",
};
const entry = (name: string) => ENGINES[name] ?? `js/${name}.ts`;

const withoutNode: BunPlugin = {
  name: "the harness without Node",
  setup(build) {
    const node = /^(node:(fs|os|path)|@lydie\/store\/node)$/;
    build.onResolve({ filter: node }, () => ({ path: store }));
  },
};
// Its build for browsers decodes with an element of the page.
const withoutPage: BunPlugin = {
  name: "no page",
  setup(build) {
    build.onResolve({ filter: /^decode-named-character-reference$/ }, ({ path, importer }) => ({
      // Resolved as Bun would run it, which is without a page.
      path: Bun.resolveSync(path, join(importer, "..")),
    }));
  },
};

// A script that needs what a phone's JavaScript does not have ends the app as it starts, so each is run here
// as there: in a context with nothing but the language and the host.
async function starts(name: string) {
  const nothing = () => {};
  const host = new Proxy({}, { get: () => nothing });
  const context = createContext({ console, __host: host, __folders: { temporary: "" } });
  const read = (script: string) => Bun.file(join(outdir, `${script}.js`)).text();
  const isEngine = name in ENGINES;
  if (!isEngine && name !== "globals") runInContext(await read("globals"), context);
  try {
    runInContext(await read(name), context);
  } catch (error) {
    throw new Error(`${name}.js would not start on a phone: ${String(error)}`, { cause: error });
  }
}

const names = [
  "globals",
  "core",
  ...Object.keys(ENGINES),
  ...(process.argv.includes("--shipped")
    ? []
    : ["bench", "replay", "conformance", "host-suite", "speed"]),
];
const made = await Promise.all(
  names.map(async (name) => {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dir, entry(name))],
      format: "iife",
      target: "browser",
      minify: true,
      plugins: name === "replay" ? [withoutPage, withoutNode] : [withoutPage],
    });
    if (!result.success) throw new AggregateError(result.logs, name);
    return Bun.write(join(outdir, `${name}.js`), result.outputs[0]!);
  }),
);
for (const name of names) await starts(name);
console.log(made.map((bytes) => `${Math.round(bytes / 1024)} KB`).join(", "));
