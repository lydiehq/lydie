import { readdirSync, readFileSync, rmSync } from "node:fs";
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
  // `--differing`: only the names of those that would change or are new, as JSON.
  if (process.argv.includes("--differing")) {
    const differing = scripts.filter((script) => {
      try {
        const held = readFileSync(join(dir, fileName(script)), "utf8");
        return !Bun.deepEquals(JSON.parse(held), JSON.parse(JSON.stringify(record(suite, script))));
      } catch {
        return true;
      }
    });
    console.log(JSON.stringify(differing.map(({ name }) => name)));
    return;
  }
  const written = new Set<string>();
  let bytes = 0;
  for (const script of scripts) {
    const name = fileName(script);
    if (written.has(name)) throw new Error(`two scripts write ${name}`);
    written.add(name);
    const text = `${JSON.stringify(record(suite, script))}\n`;
    if (text !== `${JSON.stringify(record(suite, script))}\n`)
      throw new Error(`"${script.name}" is not the same when recorded twice`);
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
