// The files port on a directory of this disk: `node:fs` and @parcel/watcher (FSEvents, inotify,
// ReadDirectoryChangesW). The default for `openVault`.
import { randomBytes } from "node:crypto";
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
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import watcher from "@parcel/watcher";

import type { VaultChange, VaultDirEntry, VaultFiles, VaultPath } from "./files.ts";
import { isPlainRelativePath, TEMP_MARKER } from "./paths.ts";
import { IGNORED } from "./watch.ts";

// Test hook: runs after the temp file is complete and before it replaces the target, so a test can
// simulate a crash at the worst moment. Paths are absolute.
export type WriteHooks = { beforeRename?(temp: string, target: string): void | Promise<void> };

export type NodeVaultFilesOptions = { hooks?: WriteHooks };

// `root`: the folder's absolute (real) path.
export function nodeVaultFiles(root: string, options: NodeVaultFilesOptions = {}): VaultFiles {
  const abs = (path: VaultPath) => (path === "" ? root : join(root, path));
  return {
    async stat(path) {
      try {
        const info = await lstat(abs(path));
        return {
          kind: info.isFile() ? "file" : info.isDirectory() ? "dir" : "other",
          mtime: Math.floor(info.mtimeMs),
          size: info.size,
        };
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
        const [bytes, info] = await Promise.all([readFile(full), stat(full)]);
        return { bytes, mtime: Math.floor(info.mtimeMs), size: info.size };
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
    write: (path, data) => atomicWrite(abs(path), data, options.hooks),
    move: (from, to) => move(abs(from), abs(to)),
    async remove(path, removeOptions) {
      await rm(abs(path), { force: true, recursive: removeOptions?.recursive ?? false });
    },
    removeIfEmpty: (dir) => removeIfEmpty(abs(dir)),
    async mkdir(path) {
      await mkdir(abs(path), { recursive: true });
    },
    contains: async (path, containsOptions) =>
      (await resolveInside(root, path, containsOptions)) !== null,
    async watch(listener) {
      const subscription = await watcher.subscribe(
        root,
        (error, events) => {
          if (error) {
            listener([{ type: "rescan" }]);
            return;
          }
          const changes: VaultChange[] = [];
          for (const event of events) {
            const rel = relative(root, event.path);
            if (rel === "" || rel.startsWith("..")) continue;
            changes.push({ type: event.type, path: sep === "/" ? rel : rel.split(sep).join("/") });
          }
          if (changes.length) listener(changes);
        },
        { ignore: IGNORED },
      );
      return { close: () => subscription.unsubscribe() };
    },
  };
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

// Writes `data` next to `target` under a hidden temp name, flushes it, then renames it over the
// target. A crash at any point leaves either the old or the new file, never a partial one.
// Leftover temp files are hidden (never indexed) and removed by the next full scan. Resolves the
// written file's mtime and size (a rename keeps them), as `stat` would report them.
export async function atomicWrite(
  target: string,
  data: Uint8Array | string,
  hooks?: WriteHooks,
): Promise<{ mtime: number; size: number }> {
  const dir = dirname(target);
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
    await handle.writeFile(data);
    await handle.sync();
    info = await handle.stat();
  } finally {
    await handle.close();
  }
  try {
    await hooks?.beforeRename?.(temp, target);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return { mtime: Math.floor(info.mtimeMs), size: info.size };
}

async function move(from: string, to: string): Promise<boolean> {
  if (from === to) return true;
  if (!(await exists(from))) return false;
  // A case-only rename on a case-insensitive disk: `to` "exists" because it is `from`.
  if (from.toLowerCase() !== to.toLowerCase() && (await exists(to))) {
    throw new Error(`Refusing to overwrite ${to}`);
  }
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  return true;
}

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
// apps/desktop's workspace-fs.ts.
export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

// The absolute path of vault-relative `path` with every existing component's symlinks resolved,
// or null when it is not a plain relative path or resolves outside `root` (a real path). The
// target need not exist; its nearest existing ancestor must resolve inside the vault. With
// `followLast: false` a symlink in the last component is not followed (for removing or replacing
// the entry itself): only its parent must resolve inside.
export async function resolveInside(
  root: string,
  path: string,
  { followLast = true }: { followLast?: boolean } = {},
): Promise<string | null> {
  if (!isPlainRelativePath(path)) return null;
  const parts = path.split("/");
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
