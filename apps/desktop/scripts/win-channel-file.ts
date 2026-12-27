// Writes the Windows channel file (alpha.yml) and each installer's blockmap from the installers in
// dist/ as they are now. The release workflow packages each arch's installer in its own run and
// may sign them afterwards, which changes their bytes: electron-builder's own channel file would
// list only the last arch, with the hashes from before signing.
//
// bun scripts/win-channel-file.ts [--arch x64,arm64]
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { channelFileName, channelOf, parseVersion } from "../src/main/update-feed.ts";

type Installer = { url: string; sha512: string; size: number };

// electron-builder's own blockmap code, from the copy it uses.
const fromBuilder = createRequire(createRequire(import.meta.url).resolve("electron-builder"));
const { buildBlockMap } = fromBuilder("app-builder-lib/out/targets/blockmap/blockmap") as {
  buildBlockMap(
    file: string,
    format: "gzip",
    outFile: string,
  ): Promise<{ sha512: string; size: number }>;
};

export async function writeWinChannelFile(options: {
  dist: string;
  version: string;
  arches: readonly string[];
  signed: boolean;
  releaseDate?: Date;
}): Promise<string> {
  const parsed = parseVersion(options.version);
  if (!parsed) throw new Error(`not a semver version: ${options.version}`);
  const suffix = options.signed ? "" : "-unsigned";
  const installers: Installer[] = [];
  for (const arch of options.arches) {
    const url = `Lydie-Setup-${options.version}-${arch}${suffix}.exe`;
    const path = join(options.dist, url);
    // Compressed like electron-builder's (NsisTarget), so the updater reads it the same way.
    const { sha512, size } = await buildBlockMap(path, "gzip", `${path}.blockmap`);
    installers.push({ url, sha512, size });
  }
  const [first] = installers;
  if (!first) throw new Error("no arch given");
  // electron-builder's layout; `path` and the top-level `sha512` are for old updaters.
  const lines = [
    `version: ${options.version}`,
    "files:",
    ...installers.flatMap((file) => [
      `  - url: ${file.url}`,
      `    sha512: ${file.sha512}`,
      `    size: ${file.size}`,
    ]),
    `path: ${first.url}`,
    `sha512: ${first.sha512}`,
    `releaseDate: '${(options.releaseDate ?? new Date()).toISOString()}'`,
  ];
  const name = channelFileName(channelOf(parsed), "win32", "x64");
  writeFileSync(join(options.dist, name), `${lines.join("\n")}\n`);
  return name;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { arch: { type: "string", default: "x64,arm64" } } });
  const root = join(import.meta.dirname, "..");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    version: string;
  };
  const name = await writeWinChannelFile({
    dist: join(root, "dist"),
    version,
    arches: (values.arch ?? "").split(",").filter(Boolean),
    signed: process.env.WIN_SIGNED === "true",
  });
  console.log(`Wrote dist/${name} and the installers' blockmaps`);
}
