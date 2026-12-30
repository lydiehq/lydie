// bun bundle.ts <hermes> <folder>: the engine's scripts as bytecode, one for each schema and way of drawing tables.
import { rmSync } from "node:fs";
import { join } from "node:path";

import { $ } from "bun";

const [hermes, folder] = process.argv.slice(2) as [string, string];
const packages = join(import.meta.dir, "../../../../packages");
const both = (name: string, entry: string) =>
  ["object", "grid"].map((tables) => ({ name: `${name}-${tables}`, entry, tables }));
const engines = [
  { name: "standard", entry: join(import.meta.dir, "standard.ts"), tables: "object" },
  { name: "shared-standard", entry: join(import.meta.dir, "shared-standard.ts"), tables: "grid" },
  { name: "shared", entry: join(packages, "host/src/engine/plume-hosted.ts"), tables: "grid" },
  ...both("lydie", join(packages, "host/src/engine/plume.ts")),
  ...both("hosted", join(packages, "plume-lydie/native/hosted.ts")),
];

const source = join(folder, "source");
rmSync(folder, { recursive: true, force: true });
for (const { name, entry, tables } of engines) {
  const { success, logs, outputs } = await Bun.build({
    entrypoints: [entry],
    format: "iife",
    target: "browser",
    minify: true,
    define: { PLUME_TABLES: JSON.stringify(tables) },
  });
  if (!success) throw new AggregateError(logs, name);
  await Bun.write(join(source, `${name}.js`), outputs[0]!);
}
await $`bun ${join(import.meta.dir, "../../hermes.ts")} compile ${hermes} ${source} ${folder}`;
