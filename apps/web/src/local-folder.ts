// This browser's own workspace is a folder of Markdown in OPFS (`workspaces/<id>/`), kept by the
// same file bridge as a desktop folder; its database (`lydie-folder-<id>.db`) is the index, and
// snapshots live beside the folder (`workspaces/<id>.versions/`). Where OPFS is missing, and in the
// try-outs, the folder and the database live in memory.
import {
  finishFolderFrom,
  handleVaultFiles,
  memoryVaultFiles,
  openVaultWith,
  writeFolderFrom,
} from "@lydie/bridge-fs/browser";
import type { DirectoryHandle, Vault, VaultFiles } from "@lydie/bridge-fs/browser";
import type { GettingStartedMode } from "@lydie/contract";
import { uuid } from "@lydie/runtime";
import type { Blob as BlobPort, Exports } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { deleteWebDatabaseFiles, openWebStore, WASQLiteVFS } from "@lydie/store/web";
import type { WebStore } from "@lydie/store/web";

import { firstScreenRead } from "./after-index.ts";
import { folderIndexName } from "./early.ts";

const WORKSPACES = "workspaces";

export type FolderOptions = {
  workspaceId: string;
  name: string;
  // The Getting started page a folder opened for the first time gets, if any.
  gettingStarted: GettingStartedMode | false;
  exports?: Exports;
};

export type LocalFolder = { vault: Vault; persistent: boolean };

async function open(
  options: FolderOptions,
  files: VaultFiles,
  versionFiles: VaultFiles,
  store: () => Promise<WebStore>,
  databasePath: string,
  indexInBackground = false,
): Promise<Vault> {
  let index: WebStore | null = null;
  const t0 = performance.now();
  const vault = await openVaultWith({
    folder: options.name,
    files,
    databasePath,
    async openStore() {
      const opening = performance.now();
      const opened = await store();
      index = opened;
      performance.measure("lydie:open-index", { start: opening });
      return opened;
    },
    versionFiles,
    workspaceId: options.workspaceId,
    gettingStarted: options.gettingStarted,
    noGit: "git needs a folder on a computer",
    ...(indexInBackground
      ? {
          indexInBackground,
          indexAfter: firstScreenRead(async () => {
            await index?.query(queries.workspace(options.workspaceId));
          }),
        }
      : {}),
    ...(options.exports ? { exports: options.exports } : {}),
    onError: (error) => console.error("[folder]", error),
  });
  void vault.indexed.then(
    () => performance.measure("lydie:index", { start: t0 }),
    () => {},
  );
  // The index's row is the workspace's name (workspace.rename changes it). A new or rebuilt index
  // gets the name the host kept.
  const [row] = await vault.store.query(queries.workspace(options.workspaceId));
  if (!row) await vault.store.workspaces.put({ id: options.workspaceId, name: options.name });
  return vault;
}

// A folder and its index in memory: nothing is kept, nothing is written to the page's storage.
export async function openMemoryFolder(
  options: FolderOptions,
  initial?: Record<string, string | Uint8Array>,
): Promise<LocalFolder> {
  const name = `lydie-memory-${uuid()}.db`;
  const vault = await open(
    options,
    memoryVaultFiles(initial),
    memoryVaultFiles(),
    () => openWebStore({ dbFilename: name, vfs: WASQLiteVFS.InMemoryVfs }),
    name,
  );
  return { vault, persistent: false };
}

export async function opfsRoot(): Promise<DirectoryHandle | null> {
  try {
    // DOM's types lack the handles' async iteration.
    return (await navigator.storage.getDirectory()) as unknown as DirectoryHandle;
  } catch {
    return null;
  }
}

type Dirs = { folder: DirectoryHandle; versions: DirectoryHandle };

async function dirsOf(root: DirectoryHandle, workspaceId: string): Promise<Dirs> {
  const all = await root.getDirectoryHandle(WORKSPACES, { create: true });
  return {
    folder: await all.getDirectoryHandle(workspaceId, { create: true }),
    versions: await all.getDirectoryHandle(`${workspaceId}.versions`, { create: true }),
  };
}

async function emptyDirectory(dir: DirectoryHandle): Promise<void> {
  const names: string[] = [];
  for await (const [name] of dir.entries()) names.push(name);
  for (const name of names) await dir.removeEntry(name, { recursive: true });
}

// The folder of a workspace whose record is gone (`localStorage` reaches the disk seconds after the
// folder does, so a browser that is killed can keep the one without the other): the newest one,
// by when it was made. `discarded`: folders waiting to be deleted.
export async function strandedFolder(
  root: DirectoryHandle,
  discarded: readonly string[],
): Promise<string | null> {
  const all = await root.getDirectoryHandle(WORKSPACES).catch(() => null);
  if (!all) return null;
  let found: { id: string; at: number } | null = null;
  for await (const [id, handle] of all.entries()) {
    if (handle.kind !== "directory" || discarded.includes(id)) continue;
    const files = handleVaultFiles(handle as DirectoryHandle);
    const path = ".lydie/workspace.json";
    const at = (await files.stat(path).catch(() => null))?.mtime;
    if (at === undefined || (found && found.at >= at)) continue;
    try {
      const { workspaceId } = JSON.parse((await files.readText(path))!) as { workspaceId: unknown };
      if (workspaceId === id) found = { id, at };
    } catch {
      // Half deleted, or not a workspace.
    }
  }
  return found?.id ?? null;
}

// Best effort: a folder another tab still shows stays until a later start.
export async function deleteFolder(root: DirectoryHandle, workspaceId: string): Promise<void> {
  const all = await root.getDirectoryHandle(WORKSPACES).catch(() => null);
  if (!all) return;
  for (const name of [workspaceId, `${workspaceId}.versions`]) {
    await all.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

// The workspace's folder in OPFS, indexed. `store` is the index if it is already opening; `fill`
// writes into a folder that is still empty, before it is indexed.
export async function openOpfsFolder(
  root: DirectoryHandle,
  options: FolderOptions & {
    store?: Promise<WebStore> | null;
    fill?: (files: VaultFiles, versionFiles: VaultFiles) => Promise<void>;
  },
): Promise<LocalFolder> {
  const dirs = await dirsOf(root, options.workspaceId);
  const name = folderIndexName(options.workspaceId);
  let filled = false;
  if (options.fill && (await handleVaultFiles(dirs.folder).list(""))?.length === 0) {
    await options.fill(handleVaultFiles(dirs.folder), handleVaultFiles(dirs.versions));
    filled = true;
  }
  // A folder opened before shows what its index holds while it is compared with the files.
  const vault = await open(
    options,
    handleVaultFiles(dirs.folder),
    handleVaultFiles(dirs.versions),
    () => options.store ?? openWebStore({ dbFilename: name }),
    name,
    !filled,
  );
  return { vault, persistent: true };
}

// The database could not be moved into the folder: it is kept, untouched, and the app offers a copy
// of it (`StorageRecovery`).
export class FolderMoveError extends Error {
  constructor(
    readonly dbFilename: string,
    override readonly cause: unknown,
  ) {
    super(
      `Your notes could not be moved to their new format: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = "FolderMoveError";
  }
}

// A workspace that lived in a database (`old`, before workspaces were folders) moves into its
// folder: written out, indexed, and checked against the database. Whatever an interrupted attempt
// left (the folder, the snapshots, the index) is removed first. The caller marks the workspace a
// folder once this resolves and only then lets the old database go.
export async function moveIntoFolder(
  root: DirectoryHandle,
  options: FolderOptions & {
    old: WebStore;
    oldName: string;
    blob: BlobPort | null;
    layouts: readonly string[];
  },
): Promise<LocalFolder> {
  const dirs = await dirsOf(root, options.workspaceId);
  const name = folderIndexName(options.workspaceId);
  try {
    await emptyDirectory(dirs.folder);
    await emptyDirectory(dirs.versions);
    await deleteWebDatabaseFiles(name);
    const source = { store: options.old, blob: options.blob, workspaceId: options.workspaceId };
    await writeFolderFrom(source, handleVaultFiles(dirs.folder), handleVaultFiles(dirs.versions));
    const vault = await open(
      { ...options, gettingStarted: false },
      handleVaultFiles(dirs.folder),
      handleVaultFiles(dirs.versions),
      () => openWebStore({ dbFilename: name }),
      name,
    );
    try {
      await finishFolderFrom(source, vault, { layouts: options.layouts });
    } catch (error) {
      await vault.close().catch(() => {});
      throw error;
    }
    return { vault, persistent: true };
  } catch (error) {
    throw new FolderMoveError(options.oldName, error);
  }
}
