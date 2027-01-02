import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nodeVaultFiles, openVault } from "@lydie/bridge-fs";
import type { FileConflict, Vault, VaultFiles } from "@lydie/bridge-fs";
import { memoryVaultFiles } from "@lydie/bridge-fs/memory";

import { FolderPeer, materialise } from "../src/index.ts";
import type { FolderPeerOptions, Pages } from "../src/index.ts";

export const WORKSPACE_ID = "0193a7c0-0000-7000-8000-00000000c0de";

const scratch: string[] = [];

export function cleanup(): void {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
}

// Changes one at a time, so that no other program gets between the last look at a file and the
// rename that replaces it: no disk offers the two as one step, and nobody could keep that edit.
function inTurn(files: VaultFiles): VaultFiles {
  let turn: Promise<unknown> = Promise.resolve();
  const alone = <T>(run: () => Promise<T>): Promise<T> => {
    const done = turn.then(run);
    turn = done.catch(() => {});
    return done;
  };
  const { write, move, remove, replace } = files;
  return Object.assign(files, {
    write: (...args: Parameters<typeof write>) => alone(() => write(...args)),
    move: (...args: Parameters<typeof move>) => alone(() => move(...args)),
    remove: (...args: Parameters<typeof remove>) => alone(() => remove(...args)),
    replace: (...args: Parameters<typeof replace>) => alone(() => replace(...args)),
  });
}

// What a device's folder and its bridge keep on disk.
export type Place = { dir: string; name: string; workspaceId: string; files: VaultFiles };

export function newPlace(
  name: string,
  { disk = false, workspaceId = WORKSPACE_ID }: { disk?: boolean; workspaceId?: string } = {},
): Place {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lydie-live-folder-")));
  scratch.push(dir);
  const files = inTurn(disk ? nodeVaultFiles(join(dir, name)) : memoryVaultFiles());
  return { dir, name, workspaceId, files };
}

export type Told = { conflicts: FileConflict[]; errors: unknown[]; asked: string[][] };
export const newTold = (): Told => ({ conflicts: [], errors: [], asked: [] });

export type Running = { vault: Vault; peer: FolderPeer };

// Opens the folder, which is filled first when it is empty.
export async function run(
  place: Place,
  pages: Pages,
  told: Told,
  options: Partial<FolderPeerOptions> = {},
): Promise<Running> {
  const onError = (error: unknown) => void told.errors.push(error);
  await materialise({ pages, files: place.files, workspaceId: place.workspaceId });
  const vault = await openVault({
    folder: join(place.dir, place.name),
    files: place.files,
    databasePath: join(place.dir, "folder.sqlite"),
    watch: { debounceMs: 20, renameWindowMs: 60 },
    extractWorker: null,
    hasPeer: true,
    onError,
  });
  vault.bridge.onConflict((conflict) => told.conflicts.push(conflict));
  const peer = new FolderPeer({
    vault,
    pages,
    onError,
    onManyDeleted: (ids) => void told.asked.push([...ids]),
    ...options,
  });
  return { vault, peer };
}

// Another program changes a file: null leaves it. False when there is none.
export async function edit(
  files: VaultFiles,
  path: string,
  change: (text: string) => string | null,
): Promise<boolean> {
  for (;;) {
    const seen = await files.stat(path);
    const text = await files.readText(path);
    if (!seen || text === null) return false;
    const next = change(text);
    if (next === null) return false;
    if (await files.replace(path, next, seen)) return true;
  }
}

// Every file but `.lydie/`, path → text.
export async function folderOf(files: VaultFiles): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (at: string): Promise<void> => {
    for (const entry of (await files.list(at)) ?? []) {
      const path = at ? `${at}/${entry.name}` : entry.name;
      // An interrupted write's leftovers are the bridge's to clean up.
      if (path === ".lydie" || entry.name.includes(".lydie-tmp-")) continue;
      if (entry.kind === "dir") await walk(path);
      else out[path] = (await files.readText(path)) ?? "";
    }
  };
  await walk("");
  return out;
}
