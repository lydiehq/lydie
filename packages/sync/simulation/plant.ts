import { join } from "node:path";

import type { Mutant } from "./mutants.ts";

// Changes the source as it is loaded; the file stays as it is. Before anything of `src` is imported.
export function plant({ file, find, replace }: Mutant): void {
  const path = join(import.meta.dir, "../..", file);
  Bun.plugin({
    name: "planted bug",
    setup(build) {
      const filter = new RegExp(`${path.replace(/[.\\/]/g, "\\$&")}$`);
      build.onLoad({ filter }, async () => {
        const text = await Bun.file(path).text();
        if (text.split(find).length !== 2)
          throw new Error(`${file} does not have this once: ${find}`);
        return { contents: text.replace(find, () => replace), loader: "ts" };
      });
    },
  });
}
