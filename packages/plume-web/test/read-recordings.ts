import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import type { Recorded } from "./recordings";

export function recorded(dir: string): Recorded[] {
  const files = readdirSync(dir).filter((file) => file.endsWith(".json"));
  if (!files.length) throw new Error(`No recordings in ${dir}`);
  console.log(`${files.length} recordings of ${basename(dirname(dir))}`);
  return files.sort().map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Recorded);
}
