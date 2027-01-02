// One call that opens a folder on this disk as a Lydie workspace: the database (outside the
// folder), snapshots beside it, git, and Markdown extraction on threads, around `openVaultWith`.
// Used by the desktop main process, the CLI and the local MCP server.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import type { Actor } from "@lydie/contract";
import type { Exports } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";
import type { NodeStoreOptions } from "@lydie/store/node";

import { defaultExtractWorker, ExtractPool } from "./extract-pool.ts";
import type { ExtractWorker } from "./extract-pool.ts";
import type { VaultFiles } from "./files.ts";
import {
  gitAvailable,
  initGitRepository,
  isGitRepository,
  openGitVersions,
} from "./git-versions.ts";
import { keptDataDir, moveKeptData } from "./kept-data.ts";
import { canonicalFolder, nodeVaultFiles } from "./node-files.ts";
import type { WriteHooks } from "./node-files.ts";
import { openVaultWith } from "./open-vault.ts";
import type { DeviceState, DeviceStateStore, Vault } from "./open-vault.ts";
import type { WatchOptions } from "./watch.ts";

export { LOCAL_USER, runnableOperations } from "./open-vault.ts";
export type { Vault } from "./open-vault.ts";

export type OpenVaultOptions = {
  // The folder on this disk. With `files`, only a name for it (status, the default database path).
  folder: string;
  // The folder's files (see files.ts). Default: the directory `folder` (`nodeVaultFiles`). git
  // version history needs the default: with other files the setting falls back to snapshots.
  files?: VaultFiles;
  // The database file. Default: `<dataDir>/workspaces/<hash of the folder path>.sqlite`.
  databasePath?: string;
  // Where databases live when `databasePath` is omitted. Default: `defaultDataDir()`.
  dataDir?: string;
  // Where version history and this device's choices are when the databases are in a cache folder.
  // Default: beside the database, or `keptDataDir()` when that is in `defaultDataDir()`.
  keptDir?: string;
  // Who operations run as by default. Default: the local user `{ type: "user", id: "local" }`.
  actor?: Actor;
  // Watch the folder for changes by other programs. Default true. Off for one-shot CLI commands.
  watch?: boolean | WatchOptions;
  // Test hooks for atomic writes (the default files only).
  hooks?: WriteHooks;
  onError?: (error: unknown) => void;
  // Passed to `openNodeStore` (e.g. `workerUrl: unpackedAsar` in a packaged Electron app).
  store?: Pick<NodeStoreOptions, "workerUrl">;
  // Write a Getting started page when this open makes an empty folder a workspace (the desktop
  // app). Never in a folder that already has anything in it, such as an Obsidian vault.
  gettingStarted?: boolean;
  // Where workspace.export saves the zip (the desktop app: a save dialog).
  exports?: Exports;
  // Resolve once the database is open and `.lydie/` read, and index the folder after that
  // (`vault.indexed`); the desktop app serves windows from the database meanwhile. Operations'
  // file writes, open documents and rescans wait for the index (the bridge's queue). A folder
  // opened for the first time while empty is indexed before resolving either way.
  indexInBackground?: boolean;
  // A sync peer will be attached: what moved while the folder was closed is found as one needs it.
  hasPeer?: boolean;
  // With `indexInBackground`: indexing starts once this settles.
  indexAfter?: Promise<unknown>;
  // Starts a thread that extracts Markdown while many files are indexed (a first open). Default:
  // `extract-worker.ts` itself, which runs under Bun; a bundled app passes its build of
  // `@lydie/bridge-fs/extract-worker`. null: extract in this thread. Without a working thread the
  // index extracts here, with the same result.
  extractWorker?: ExtractWorker | null;
  // How long after a write the folder refused it is tried again. Default 5 s, then longer.
  retryMs?: number;
};

// Per-user data directory for databases of the CLI and MCP server (the desktop app passes its own).
export function defaultDataDir(): string {
  if (process.env.LYDIE_DATA_DIR) return resolve(process.env.LYDIE_DATA_DIR);
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Lydie");
  }
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "Lydie");
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "lydie");
}

// The database of a folder lives outside it (plan §1), keyed by the folder's real path.
export function databasePathFor(folder: string, dataDir: string): string {
  return databasePathOf(canonicalFolder(folder), dataDir);
}

function databasePathOf(name: string, dataDir: string): string {
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 24);
  return join(dataDir, "workspaces", `${hash}.sqlite`);
}

function deviceFile(path: string): DeviceStateStore {
  return {
    async read() {
      try {
        const value = JSON.parse(await readFile(path, "utf8")) as DeviceState;
        if (value && typeof value === "object" && value.version === 1) return value;
      } catch {
        // No file yet, or one this version cannot read: nothing was decided.
      }
      return { version: 1 };
    },
    async write(state) {
      if (!state.gitHistory) {
        await rm(path, { force: true });
        return;
      }
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
      await rename(temp, path);
    },
  };
}

export async function openVault(options: OpenVaultOptions): Promise<Vault> {
  let folder: string;
  let files: VaultFiles;
  if (options.files) {
    folder = options.folder;
    files = options.files;
  } else {
    folder = canonicalFolder(options.folder);
    if (!(await stat(folder)).isDirectory()) throw new Error(`Not a folder: ${folder}`);
    files = nodeVaultFiles(folder, options.hooks ? { hooks: options.hooks } : {});
  }
  const databasePath =
    options.databasePath ??
    (options.files ? databasePathOf : databasePathFor)(folder, options.dataDir ?? defaultDataDir());
  const beside = databasePath.replace(/\.sqlite$/, "");
  let kept = beside;
  const keptDir =
    options.keptDir ??
    (options.databasePath || options.dataDir ? null : keptDataDir(defaultDataDir()));
  if (keptDir) {
    kept = join(keptDir, "workspaces", basename(beside));
    try {
      await moveKeptData(beside, kept);
    } catch (error) {
      // Still where it was: tried again on the next open.
      kept = beside;
      (options.onError ?? console.error)(error);
    }
  }
  const worker = options.extractWorker === undefined ? defaultExtractWorker : options.extractWorker;
  return openVaultWith({
    folder,
    name: basename(folder),
    files,
    databasePath,
    async openStore() {
      await mkdir(dirname(databasePath), { recursive: true });
      return openNodeStore({ path: databasePath, ...options.store });
    },
    versionFiles: nodeVaultFiles(`${kept}.versions`, { makeRoot: true }),
    device: deviceFile(`${kept}.device.json`),
    git: options.files
      ? null
      : {
          available: gitAvailable,
          isRepository: () => isGitRepository(folder),
          init: () => initGitRepository(folder),
          open: (git) => openGitVersions({ ...git, folder }),
        },
    ...(worker ? { extractPool: (bodies) => ExtractPool.start(worker, bodies) } : {}),
    ...(options.actor ? { actor: options.actor } : {}),
    ...(options.watch !== undefined ? { watch: options.watch } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
    gettingStarted: options.gettingStarted ? "folder" : false,
    ...(options.exports ? { exports: options.exports } : {}),
    ...(options.indexInBackground ? { indexInBackground: true } : {}),
    ...(options.hasPeer ? { hasPeer: true } : {}),
    ...(options.indexAfter ? { indexAfter: options.indexAfter } : {}),
    ...(options.retryMs !== undefined ? { retryMs: options.retryMs } : {}),
  });
}
