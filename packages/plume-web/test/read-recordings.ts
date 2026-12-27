import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Recorded } from "./recordings";

export const recorded = (dir: string): Recorded[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Recorded);
