import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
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

import { TEMP_MARKER } from "./paths.ts";

// `path`, `path.win32` or `path.posix`: tests pass `win32` to check the Windows rules anywhere.
type PlatformPath = typeof path.posix;

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Text of a UTF-8 file, keeping a BOM (offsets in @lydie/markdown are into this string). null when
// the bytes are not valid UTF-8: such files are never indexed and never written.
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

export type FileRead = {
  text: string | null;
  bytes: Uint8Array;
  hash: string;
  mtime: number;
  size: number;
};

export async function readFileState(path: string): Promise<FileRead | null> {
  try {
    const [bytes, info] = await Promise.all([readFile(path), stat(path)]);
    return {
      text: decodeUtf8(bytes),
      bytes,
      hash: sha256(bytes),
      mtime: Math.floor(info.mtimeMs),
      size: info.size,
    };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

// Test hook: runs after the temp file is complete and before it replaces the target, so a test can
// simulate a crash at the worst moment.
export type WriteHooks = { beforeRename?(temp: string, target: string): void | Promise<void> };

// Writes `data` next to `target` under a hidden temp name, flushes it, then renames it over the
// target. A crash at any point leaves either the old or the new file, never a partial one.
// Leftover temp files are hidden (never indexed) and removed by `removeTempFiles`. Resolves the
// written file's mtime and size (a rename keeps them), as `readFileState` would report them.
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
    await retryLocked(() => rename(temp, target));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return { mtime: Math.floor(info.mtimeMs), size: info.size };
}

// Moves a file or folder, creating the destination's parent. Refuses to overwrite. Returns false
// when there is nothing at `from` (another program moved or deleted it first).
export async function move(from: string, to: string): Promise<boolean> {
  if (from === to) return true;
  if (!(await exists(from))) return false;
  // A case-only rename on a case-insensitive disk: `to` "exists" because it is `from`.
  if (from.toLowerCase() !== to.toLowerCase() && (await exists(to))) {
    throw new Error(`Refusing to overwrite ${to}`);
  }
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

// Removes `dir` if it is empty (ignoring .DS_Store). Returns whether it is gone.
export async function removeIfEmpty(dir: string): Promise<boolean> {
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

// Deletes temp files left by an interrupted `atomicWrite` in `dir` (not recursive).
export async function removeTempFiles(dir: string, names: readonly string[]): Promise<void> {
  await Promise.all(
    names.filter((n) => n.includes(TEMP_MARKER)).map((n) => rm(join(dir, n), { force: true })),
  );
}

// ---- Paths from untrusted data (`.lydie/` travels with a shared vault)

// Whether `target` is `root` or below it (both absolute, `root` a real path). The same rule as
// apps/desktop's workspace-fs.ts. On Windows the comparison ignores case (path.win32.relative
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

// Names Windows cannot hold or reads as something else: a ":" (a drive, or an alternate data
// stream of another file), a device name ("CON", "nul.md"), a trailing dot or space (dropped,
// so the name would be another file's). They are refused in paths from data on Windows only:
// elsewhere they are ordinary names.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
export function isWindowsSafeName(name: string): boolean {
  return !name.includes(":") && !WINDOWS_RESERVED.test(name.trimEnd()) && !/[. ]$/.test(name);
}

// A plain vault-relative path: forward slashes, no empty, `.` or `..` segments, not absolute, no
// backslashes, NUL or a drive letter, and on Windows no name it would read as another file.
export function isPlainRelativePath(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): value is string {
  if (typeof value !== "string" || value === "" || value.length > 4096) return false;
  if (/[\\\0]/.test(value) || /^[a-z]:/i.test(value) || value.startsWith("/")) return false;
  return value
    .split("/")
    .every(
      (p) => p !== "" && p !== "." && p !== ".." && (platform !== "win32" || isWindowsSafeName(p)),
    );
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
  if (!isPlainRelativePath(relativePath)) return null;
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
