import { join } from "node:path";

// Puts one of the bugs of mutants.ts into the code as it is loaded: `bun --preload` with PLANT=<its name>.
import { plugin } from "bun";

import { mutants } from "./mutants.ts";

const SCREENS = join(import.meta.dir, "../../../packages/contract/src/screens");
const mutant = mutants[process.env.PLANT ?? ""];
if (!mutant) throw new Error(`There is no bug called “${process.env.PLANT}”`);
const path = join(SCREENS, mutant.file);

plugin({
  name: "plant",
  setup(build) {
    build.onLoad({ filter: /packages\/contract\/src\/screens\/.*\.ts$/ }, async (asked) => {
      const text = await Bun.file(asked.path).text();
      if (asked.path !== path) return { contents: text, loader: "ts" };
      if (!text.includes(mutant.find))
        throw new Error(`${mutant.file} no longer has what is replaced`);
      return { contents: text.replace(mutant.find, () => mutant.replace), loader: "ts" };
    });
  },
});
