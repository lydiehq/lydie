// The files port on a directory of this disk: `node:fs` and @parcel/watcher (FSEvents, inotify,
// ReadDirectoryChangesW). The default for `openVault`.
import { randomBytes } from "node:crypto";
import { lstatSync, realpathSync, renameSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";
import path, { basename, dirname, join } from "node:path";

import { mayReplace } from "./files.ts";
import type { VaultChange, VaultDirEntry, VaultFiles, VaultPath } from "./files.ts";
import { watchNative, watchSurely } from "./native-watch.ts";
import { isPlainRelativePath, TEMP_MARKER } from "./paths.ts";
import { IGNORED } from "./watch.ts";

// `path`, `path.win32` or `path.posix`: tests pass `win32` to check the Windows rules anywhere.
type PlatformPath = typeof path.posix;

// Test hook: runs after the temp file is complete and before it replaces the target, so a test can
// simulate a crash at the worst moment. Paths are absolute.
export type WriteHooks = { beforeRename?(temp: string, target: string): void | Promise<void> };

// `makeRoot`: a folder of our own, made with its first file. A person's is not (see `rootIsThere`).
export type NodeVaultFilesOptions = { hooks?: WriteHooks; makeRoot?: boolean };

// `root`: the folder's absolute (real) path.
export function nodeVaultFiles(root: string, options: NodeVaultFilesOptions = {}): VaultFiles {
  const abs = (path: VaultPath) => (path === "" ? root : join(root, path));
  // Containment compares against the root as the native realpath gives it, as it gives the
  // paths below: on Windows a root from JavaScript's realpath can keep an 8.3 short name
  // ("RUNNER~1") that the native one expands.
  let realRoot: string | undefined;
  const resolvedRoot = async () => {
    try {
      return (realRoot ??= await realpath(root));
    } catch (error) {
      if (isMissing(error)) return root;
      throw error;
    }
  };
  // Missing parents are made, but never the folder itself: gone with its disk, or moved, it would
  // come back holding one file, and every other note would read as deleted.
  const rootIsThere = async () => {
    if (!options.makeRoot) await stat(root);
  };
  return {
    platform: process.platform,
    async stat(path) {
      try {
        const info = await lstat(abs(path), { bigint: true });
        const kind = info.isFile() ? "file" : info.isDirectory() ? "dir" : "other";
        return { kind, ...shapeOf(info, kind === "file") };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async list(dir) {
      try {
        const dirents = await readdir(abs(dir), { withFileTypes: true });
        return dirents.map((d): VaultDirEntry => ({
          name: d.name,
          kind: d.isFile() ? "file" : d.isDirectory() ? "dir" : "other",
        }));
      } catch (error) {
        if (isMissing(error) || (error as NodeJS.ErrnoException).code === "EACCES") return null;
        throw error;
      }
    },
    async read(path) {
      try {
        const full = abs(path);
        // Stat before reading: a file replaced in between then has a newer mtime than the one
        // recorded with its content, so the next mtime+size check reads it again.
        const info = await stat(full, { bigint: true });
        const bytes = await readFile(full);
        return { bytes, ...shapeOf(info, true) };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async readText(path) {
      try {
        return await readFile(abs(path), "utf8");
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async write(path, data) {
      await rootIsThere();
      return atomicWrite(abs(path), data, options.hooks);
    },
    async replace(path, data, seen) {
      if (seen === null) await rootIsThere();
      const target = abs(path);
      const isRight = () => {
        const info = lstatSync(target, { bigint: true, throwIfNoEntry: false });
        return mayReplace(info ? shapeOf(info, true) : null, seen);
      };
      return writeOver(target, data, isRight, options.hooks);
    },
    move: (from, to) => move(abs(from), abs(to)),
    remove: (path, removeOptions) => remove(abs(path), removeOptions),
    removeIfEmpty: (dir) => removeIfEmpty(abs(dir)),
    async mkdir(path) {
      await rootIsThere();
      await mkdir(abs(path), { recursive: true });
    },
    contains: async (path, containsOptions) =>
      (await resolveInside(await resolvedRoot(), path, containsOptions)) !== null,
    watch: (listener) =>
      watchSurely(watchNative)(root, IGNORED, (error, events) => {
        if (error) {
          listener([{ type: "rescan" }]);
          return;
        }
        const changes: VaultChange[] = [];
        for (const event of events) {
          // Vault-relative with forward slashes, whatever the OS reported.
          const rel = relativeKey(root, event.path);
          if (rel === null || rel === "") continue;
          // On Windows a ":" is a drive or an alternate data stream of another file, never a
          // name: such a path is not a key.
          if (process.platform === "win32" && rel.includes(":")) continue;
          changes.push({ type: event.type, path: rel });
        }
        if (changes.length) listener(changes);
      }),
  };
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

// mtime, size and, for a file, its identity. Read as bigints: Windows file ids are 64 bits, more
// than a double holds. The creation time tells a file from a later one given a freed inode.
function shapeOf(info: BigIntStats, file: boolean): { mtime: number; size: number; id?: string } {
  const shape = { mtime: Number(info.mtimeMs), size: Number(info.size) };
  if (!file || info.ino === 0n) return shape;
  return { ...shape, id: `${info.dev}:${info.ino}:${info.birthtimeNs}` };
}

async function lstatOrNull(path: string): Promise<BigIntStats | null> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

// Writes `data` next to `target` under a hidden temp name, flushes it, then renames it over the
// target. A crash at any point leaves either the old or the new file, never a partial one.
// Leftover temp files are hidden (never indexed) and removed by the next full scan. Resolves the
// written file's mtime, size and id (a rename keeps them), as `stat` would report them.
export async function atomicWrite(
  target: string,
  data: Uint8Array | string,
  hooks?: WriteHooks,
): Promise<{ mtime: number; size: number; id?: string }> {
  return (await writeOver(target, data, null, hooks))!;
}

// null, and nothing written, when `isRight` says no, asked at once and again when the new file is ready.
// The last look and the rename are one step of this process: with an `await` between them, what another
// program saved meanwhile was written over.
async function writeOver(
  target: string,
  data: Uint8Array | string,
  isRight: (() => boolean) | null,
  hooks?: WriteHooks,
): Promise<{ mtime: number; size: number; id?: string } | null> {
  const dir = dirname(target);
  if (isRight && !isRight()) return null;
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${basename(target)}${TEMP_MARKER}${randomBytes(4).toString("hex")}`);
  let mode = 0o644;
  try {
    mode = (await stat(target)).mode & 0o777;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const handle = await open(temp, "wx", mode);
  let info;
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
      info = await handle.stat({ bigint: true });
    } finally {
      await handle.close();
    }
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  try {
    await hooks?.beforeRename?.(temp, target);
    const isDone = await retryLocked(async () => {
      if (isRight && !isRight()) return false;
      renameSync(temp, target);
      return true;
    });
    if (!isDone) {
      await rm(temp, { force: true });
      return null;
    }
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return shapeOf(info, true);
}

async function move(from: string, to: string): Promise<boolean> {
  if (from === to) return true;
  const [source, target] = await Promise.all([lstatOrNull(from), lstatOrNull(to)]);
  if (!source) return false;
  // A case-only rename on a case-insensitive disk: `to` "exists" because it is `from`. On a
  // case-sensitive one it is another file. Ids as bigint: Windows' exceed 2^53.
  const sameEntry =
    from.toLowerCase() === to.toLowerCase() &&
    target?.dev === source.dev &&
    target.ino === source.ino;
  if (target && !sameEntry) throw new Error(`Refusing to overwrite ${to}`);
  await mkdir(dirname(to), { recursive: true });
  try {
    await retryLocked(() => rename(from, to));
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  return true;
}

// Deletes a file or folder; nothing there is fine. Retried while another program holds it.
export function remove(target: string, options: { recursive?: boolean } = {}): Promise<void> {
  return retryLocked(() => rm(target, { force: true, recursive: options.recursive ?? false }));
}

const LOCKED = new Set(["EBUSY", "EPERM", "EACCES"]);

// On Windows a file another program has open (an editor, a sync client, antivirus scanning a
// file that was just written) cannot be renamed over or deleted for a moment: EBUSY, EPERM or
// EACCES. Such a call is retried for up to about a second before the error is passed on.
// Elsewhere those errors are real and are passed on at once.
export async function retryLocked<T>(
  fn: () => Promise<T>,
  { platform = process.platform, delays = LOCK_DELAYS }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (platform !== "win32" || !code || !LOCKED.has(code) || attempt >= delays.length) {
        throw error;
      }
      await new Promise((done) => setTimeout(done, delays[attempt]));
    }
  }
}

const LOCK_DELAYS = [10, 20, 40, 80, 150, 250, 450];

export type RetryOptions = { platform?: NodeJS.Platform; delays?: readonly number[] };

async function removeIfEmpty(dir: string): Promise<boolean> {
  try {
    const names = await readdir(dir);
    if (names.some((n) => n !== ".DS_Store")) return false;
    if (names.length) await rm(join(dir, ".DS_Store"), { force: true });
    await rmdir(dir);
    return true;
  } catch (error) {
    if (isMissing(error)) return true;
    return false;
  }
}

// ---- Paths from untrusted data (`.lydie/` travels with a shared vault)

// Whether `target` is `root` or below it (both absolute, `root` a real path). The same rule as
// apps/desktop's asset-path.ts. On Windows the comparison ignores case (path.win32.relative
// does), a path on another drive or share is outside, and a `\\?\` prefix on either side is
// read as the plain path it stands for.
export function isInside(root: string, target: string, paths: PlatformPath = path): boolean {
  return relativeIn(root, target, paths) !== null;
}

function relativeIn(root: string, target: string, paths: PlatformPath): string | null {
  const plain = (p: string) =>
    paths.sep === "\\" ? p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "") : p;
  const rel = paths.relative(plain(root), plain(target));
  const inside =
    rel === "" || (!rel.startsWith(`..${paths.sep}`) && rel !== ".." && !paths.isAbsolute(rel));
  return inside ? rel : null;
}

// The vault-relative path (forward slashes) of an absolute path the OS reported, such as a
// watcher event, or null when it is not inside `root`.
export function relativeKey(
  root: string,
  absolute: string,
  paths: PlatformPath = path,
): string | null {
  const rel = relativeIn(root, absolute, paths);
  if (rel === null || paths.sep === "/") return rel;
  return rel.split(paths.sep).join("/");
}

// The real path of a folder, used as its identity (the database and the MCP token are found by
// it). On Windows the native call is used: it gives the folder's own case and drive letter, so
// "c:\notes" and "C:\Notes" are the same folder; Node's JavaScript realpath keeps the case it
// was given. It fails on some RAM disks and network drives, which then fall back.
export function canonicalFolder(folder: string, platform: NodeJS.Platform = process.platform) {
  const absolute = path.resolve(folder);
  if (platform === "win32") {
    try {
      return realpathSync.native(absolute);
    } catch {
      // Falls through to the JavaScript implementation.
    }
  }
  return realpathSync(absolute);
}

// The absolute path of vault-relative `path` with every existing component's symlinks resolved,
// or null when it is not a plain relative path or resolves outside `root` (a real path). The
// target need not exist; its nearest existing ancestor must resolve inside the vault. With
// `followLast: false` a symlink in the last component is not followed (for removing or replacing
// the entry itself): only its parent must resolve inside.
export async function resolveInside(
  root: string,
  relativePath: string,
  { followLast = true }: { followLast?: boolean } = {},
): Promise<string | null> {
  if (!isPlainRelativePath(relativePath, process.platform)) return null;
  const parts = relativePath.split("/");
  const last = followLast ? null : parts.pop()!;
  const missing: string[] = [];
  let probe = join(root, ...parts);
  for (;;) {
    try {
      const real = await realpath(probe);
      const abs = join(real, ...missing.reverse());
      if (!isInside(root, abs)) return null;
      return last === null ? abs : join(abs, last);
    } catch (error) {
      if (!isMissing(error)) throw error;
      if (probe === root) return null;
      missing.push(basename(probe));
      probe = dirname(probe);
    }
  }
}
