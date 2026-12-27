import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { fileName, record } from "./conformance";
import type { AuthoredScript, Suite } from "./conformance";

// Writes the recordings of conformance scripts into a directory, one file a script, and removes
// files of scripts that are gone.
export async function writeRecordings(
  suite: Suite,
  scripts: readonly AuthoredScript[],
  dir: string,
) {
  const written = new Set<string>();
  let bytes = 0;
  for (const script of scripts) {
    const name = fileName(script);
    if (written.has(name)) throw new Error(`two scripts write ${name}`);
    written.add(name);
    const text = `${JSON.stringify(record(suite, script))}\n`;
    bytes += text.length;
    await Bun.write(join(dir, name), text);
  }
  for (const file of readdirSync(dir)) {
    if (file.endsWith(".json") && !written.has(file)) rmSync(join(dir, file));
  }
  // Laid out as the repository's formatter lays out JSON, so `format:check` passes; the drift test
  // compares what the files hold, not their bytes.
  Bun.spawnSync([process.execPath, "fmt", dir], { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`${written.size} scripts, ${(bytes / 1024).toFixed(0)} KB in ${dir}`);
}
