// The files in a vault that are not notes: images, PDFs, recordings and documents, wherever they are.
import { contentTypeOfFile, isSystemFile } from "@lydie/contract";

import type { VaultFiles } from "./files.ts";
import { deriveId } from "./ids.ts";
import { baseName, isHiddenName, joinKey } from "./paths.ts";
import { mapLimit } from "./queue.ts";

export type VaultFile = { path: string; mtime: number; size: number };

// Hashing reads a file whole, and so does showing it.
const MAX_SIZE = 512 * 1024 * 1024;

const typeOf = (path: string) => contentTypeOfFile(baseName(path));

export function isVaultFile(path: string): boolean {
  const type = typeOf(path);
  return (
    type !== "application/octet-stream" &&
    type !== "text/markdown" &&
    !isSystemFile(path) &&
    !path.split("/").some(isHiddenName)
  );
}

// `skipped`: the folder's exclude patterns.
export async function listVaultFiles(
  files: VaultFiles,
  skipped: (path: string) => boolean,
): Promise<VaultFile[]> {
  const paths: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const inside: string[] = [];
    for (const { name, kind } of (await files.list(dir)) ?? []) {
      const path = joinKey(dir, name);
      if (isHiddenName(name) || skipped(path)) continue;
      if (kind === "dir") inside.push(path);
      else if (kind === "file" && isVaultFile(path)) paths.push(path);
    }
    await Promise.all(inside.map(walk));
  };
  await walk("");
  const found = await mapLimit(paths.sort(), 32, async (path) => {
    const info = await files.stat(path);
    if (info?.kind !== "file" || info.size > MAX_SIZE) return null;
    return { path, mtime: info.mtime, size: info.size };
  });
  return found.filter((f) => f !== null);
}

// Derived from the path, so a rebuilt database gives the same id without a record in the folder.
export const vaultFileId = (workspaceId: string, path: string) =>
  deriveId(workspaceId, `file:${path}`);

// What an attachment row calls each file: its name, or its path where another file has that name
// too (as Obsidian links to it).
export function vaultFileNames(
  paths: readonly string[],
  others: readonly string[],
): Map<string, string> {
  const count = new Map<string, number>();
  const key = (path: string) => baseName(path).toLowerCase();
  for (const path of [...paths, ...others]) count.set(key(path), (count.get(key(path)) ?? 0) + 1);
  return new Map(
    paths.map((path) => [
      path,
      count.get(key(path)) === 1 || path.length > 255 ? baseName(path) : path,
    ]),
  );
}

export const vaultFileType = typeOf;
