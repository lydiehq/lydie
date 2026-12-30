// bun prepare.ts: SQLite's amalgamation, which the repository does not have. The build scripts run it.
import { exists, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { $ } from "bun";

const VERSION = "3530400";
const SHA256 = "1e71ddf93849c6a6ecf58b827c0692073d2dd7ee40196158068f7b29f422e87d";

const here = (path: string) => join(import.meta.dir, path);
const source = here("Sources/CSQLite/vendor/sqlite3.c");
const header = here("Sources/CSQLite/include/sqlite3.h");
// Its version is in both: a new one replaces them.
const mark = here("Sources/CSQLite/vendor/version");

const present =
  (await exists(source)) &&
  (await exists(header)) &&
  (await Bun.file(mark)
    .text()
    .catch(() => "")) === VERSION;
if (!present) {
  const name = `sqlite-amalgamation-${VERSION}`;
  const answer = await fetch(`https://sqlite.org/2026/${name}.zip`);
  if (!answer.ok) throw new Error(`SQLite: ${answer.status}`);
  const zip = await answer.bytes();
  const sum = new Bun.CryptoHasher("sha256").update(zip).digest("hex");
  if (sum !== SHA256) throw new Error(`SQLite's download is not the one expected: ${sum}`);
  const folder = here("build/sqlite");
  await mkdir(folder, { recursive: true });
  await Bun.write(join(folder, "a.zip"), zip);
  await $`unzip -oqj ${join(folder, "a.zip")} -d ${folder}`;
  await Bun.write(source, Bun.file(join(folder, "sqlite3.c")));
  await Bun.write(header, Bun.file(join(folder, "sqlite3.h")));
  await Bun.write(mark, VERSION);
}
