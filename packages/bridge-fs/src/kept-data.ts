// Where the CLI and the local MCP server keep what the folder cannot give back (version history,
// this device's choices): the system may empty a cache folder, where their databases are.
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { VersionRecord } from "@lydie/runtime";

// Not the desktop app's folder: it keeps a history of its own for the same folders, and two
// programs writing one would drop each other's versions.
export function keptDataDir(dataDir: string): string {
  if (process.env.LYDIE_DATA_DIR || process.platform === "win32") return dataDir;
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "Lydie", "cli");
  }
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "lydie");
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

async function move(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Another process moved it first.
    if (code === "ENOENT") return;
    if (code !== "EXDEV") throw error;
    // Another disk: complete there before it has its name.
    const temp = `${to}.${process.pid}.tmp`;
    await cp(from, temp, { recursive: true });
    await rename(temp, to);
    await rm(from, { recursive: true, force: true });
  }
}

async function recordsIn(path: string): Promise<VersionRecord[]> {
  try {
    const { records } = JSON.parse(await readFile(path, "utf8")) as { records?: unknown };
    return Array.isArray(records) ? (records as VersionRecord[]) : [];
  } catch {
    return [];
  }
}

// Version history (`version-store.ts`) from both places, which an older version of the CLI used
// since the move leaves behind. Nothing is deleted before its copy is listed.
async function mergeVersions(from: string, to: string): Promise<void> {
  for (const name of await readdir(from)) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    const texts = join(from, id);
    if (await exists(texts)) {
      await cp(texts, join(to, id), { recursive: true, force: false });
    }
    const all = new Map(
      [...(await recordsIn(join(from, name))), ...(await recordsIn(join(to, name)))].map((r) => [
        r.id,
        r,
      ]),
    );
    const records = [...all.values()].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
    );
    const temp = join(to, `${name}.${process.pid}.tmp`);
    await writeFile(temp, `${JSON.stringify({ version: 1, records })}\n`);
    await rename(temp, join(to, name));
  }
  await rm(from, { recursive: true, force: true });
}

// Moves a workspace's kept files from beside its database (`from`) to `to` (paths without their
// endings).
export async function moveKeptData(from: string, to: string): Promise<void> {
  if (from === to) return;
  if (await exists(`${from}.versions`)) {
    if (await exists(`${to}.versions`)) await mergeVersions(`${from}.versions`, `${to}.versions`);
    else await move(`${from}.versions`, `${to}.versions`);
  }
  if ((await exists(`${from}.device.json`)) && !(await exists(`${to}.device.json`))) {
    await move(`${from}.device.json`, `${to}.device.json`);
  }
}
