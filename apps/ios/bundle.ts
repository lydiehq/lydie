// bun bundle.ts <folder> [--shipped]: the scripts the app loads, the core and the editor's engine, without
// those of the tests when shipped.
import { join } from "node:path";

const outdir = process.argv[2]!;
const store = join(import.meta.dir, "js/replay-store.ts");
const entry = (name: string) =>
  name === "editor" ? "../../packages/host/src/engine/plume-hosted.ts" : `js/${name}.ts`;
const made = await Promise.all(
  (process.argv.includes("--shipped")
    ? ["globals", "core", "editor"]
    : ["globals", "core", "editor", "bench", "replay", "conformance"]
  ).map((name) =>
    Bun.build({
      entrypoints: [join(import.meta.dir, entry(name))],
      format: "iife",
      target: "browser",
      minify: true,
      plugins:
        name === "replay"
          ? [
              {
                name: "the harness without Node",
                setup(build) {
                  const node = /^(node:(fs|os|path)|@lydie\/store\/node)$/;
                  build.onResolve({ filter: node }, () => ({ path: store }));
                },
              },
            ]
          : [],
    }).then(async (result) => {
      if (!result.success) throw new AggregateError(result.logs, name);
      return Bun.write(join(outdir, `${name}.js`), result.outputs[0]!);
    }),
  ),
);
console.log(made.map((bytes) => `${Math.round(bytes / 1024)} KB`).join(", "));
