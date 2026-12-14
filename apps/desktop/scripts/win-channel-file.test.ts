import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { writeWinChannelFile } from "./win-channel-file.ts";

let dist: string;

afterEach(() => rmSync(dist, { recursive: true, force: true }));

function installer(name: string, bytes: number) {
  const data = Buffer.alloc(bytes, name);
  writeFileSync(join(dist, name), data);
  return { sha512: createHash("sha512").update(data).digest("base64"), size: data.length };
}

test("lists every arch's installer as it is on disk, with a blockmap of the same bytes", async () => {
  dist = mkdtempSync(join(tmpdir(), "lydie-win-channel-"));
  const x64 = installer("Lydie-Setup-2.0.0-alpha.12-x64.exe", 100_000);
  const arm64 = installer("Lydie-Setup-2.0.0-alpha.12-arm64.exe", 70_000);

  const name = await writeWinChannelFile({
    dist,
    version: "2.0.0-alpha.12",
    arches: ["x64", "arm64"],
    signed: true,
    releaseDate: new Date("2026-12-14T12:00:00.000Z"),
  });

  expect(name).toBe("alpha.yml");
  expect(Bun.YAML.parse(readFileSync(join(dist, name), "utf8"))).toEqual({
    version: "2.0.0-alpha.12",
    files: [
      { url: "Lydie-Setup-2.0.0-alpha.12-x64.exe", ...x64 },
      { url: "Lydie-Setup-2.0.0-alpha.12-arm64.exe", ...arm64 },
    ],
    path: "Lydie-Setup-2.0.0-alpha.12-x64.exe",
    sha512: x64.sha512,
    releaseDate: "2026-12-14T12:00:00.000Z",
  });
  const blockmap = JSON.parse(
    gunzipSync(
      readFileSync(join(dist, "Lydie-Setup-2.0.0-alpha.12-arm64.exe.blockmap")),
    ).toString(),
  ) as { files: { sizes: number[] }[] };
  expect(blockmap.files[0]?.sizes.reduce((sum, size) => sum + size, 0)).toBe(arm64.size);
});

test("an unsigned build reads the -unsigned installers", async () => {
  dist = mkdtempSync(join(tmpdir(), "lydie-win-channel-"));
  installer("Lydie-Setup-2.1.0-x64-unsigned.exe", 1000);

  const name = await writeWinChannelFile({
    dist,
    version: "2.1.0",
    arches: ["x64"],
    signed: false,
  });

  expect(name).toBe("latest.yml");
  expect(readFileSync(join(dist, name), "utf8")).toContain(
    "url: Lydie-Setup-2.1.0-x64-unsigned.exe",
  );
  expect(existsSync(join(dist, "Lydie-Setup-2.1.0-x64-unsigned.exe.blockmap"))).toBe(true);
});
