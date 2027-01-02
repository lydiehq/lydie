// The files port: every access the bridge makes to the vault folder goes through one `VaultFiles`.
// The Node implementation (`node-files.ts`) is a directory on this disk; `memory-files.ts` keeps
// the folder in memory (tests). A folder somewhere else (one picked in a browser, a cloud drive)
// is another implementation of this port under the same bridge, not another sync peer.
//
// Paths are vault-relative and POSIX-separated ("Notes/Idea.md"); "" is the folder itself. They
// never start with "/" and never escape the folder.
import { hashOf } from "./hash.ts";

export type VaultPath = string;

// "other": anything the bridge does not follow (symlinks, devices).
export type VaultEntryKind = "file" | "dir" | "other";

export type VaultStat = {
  readonly kind: VaultEntryKind;
  // Milliseconds since the epoch, whole.
  readonly mtime: number;
  readonly size: number;
  // A file's identity on its disk (device, inode, creation time), kept across renames and in-place
  // edits; another file never has it. Absent where the port cannot tell (the browser's handles).
  readonly id?: string;
};

export type VaultDirEntry = { readonly name: string; readonly kind: VaultEntryKind };

export type VaultFileData = {
  readonly bytes: Uint8Array;
  readonly mtime: number;
  readonly size: number;
  readonly id?: string;
};

// A change to the folder. Changes made through the port are reported too: the bridge recognises
// its own writes by hash. "rescan": changes were lost (an overflow, sleep): look at everything.
export type VaultChange =
  | { readonly type: "create" | "update" | "delete"; readonly path: VaultPath }
  | { readonly type: "rescan" };

export type VaultFiles = {
  // Whose rules for names the disk has, as Node says it ("win32"). Omitted: none of its own.
  readonly platform?: string;
  // Without following links. null when nothing is there.
  stat(path: VaultPath): Promise<VaultStat | null>;
  // The names directly inside `dir`, in no particular order. null when it is not a readable folder.
  list(dir: VaultPath): Promise<VaultDirEntry[] | null>;
  // A file's bytes with the mtime and size `stat` would report. null when there is no file.
  read(path: VaultPath): Promise<VaultFileData | null>;
  // A file as UTF-8 text (bytes that are not UTF-8 decode lossily). null when there is no file.
  readText(path: VaultPath): Promise<string | null>;
  // Replaces the file atomically (a crash leaves the old or the new content, never a partial
  // file), creating missing parent folders. Resolves the new file's mtime, size and id, as `stat`
  // would report them.
  write(
    path: VaultPath,
    data: Uint8Array | string,
  ): Promise<{ mtime: number; size: number; id?: string }>;
  // `write`, only while the file is as `seen` (null: not there), or as long as there is one when nothing
  // is said. null, and nothing written, when it is not. Looked at last of all, so that what another
  // program writes or deletes meanwhile is not undone.
  replace(
    path: VaultPath,
    data: Uint8Array | string,
    seen?: { mtime: number; size: number; id?: string } | null,
  ): Promise<{ mtime: number; size: number; id?: string } | null>;
  // Moves a file or folder, creating the destination's parent. Refuses to overwrite (a case-only
  // rename is not an overwrite). false when there is nothing at `from`.
  move(from: VaultPath, to: VaultPath): Promise<boolean>;
  // Deletes a file (a folder with `recursive`). Nothing there is not an error.
  remove(path: VaultPath, options?: { recursive?: boolean }): Promise<void>;
  // Deletes `dir` if it holds nothing but a `.DS_Store`. Resolves whether it is gone.
  removeIfEmpty(dir: VaultPath): Promise<boolean>;
  // Creates a folder and its missing parents.
  mkdir(path: VaultPath): Promise<void>;
  // Whether `path` (a plain relative path) stays inside the folder once links are resolved: its
  // nearest existing ancestor must; the path need not exist. `followLast: false` does not follow
  // a link in the last name (for removing or replacing the entry itself). Paths that come from
  // data in the folder (`.lydie/attachments.json`, settings) are checked with this before use.
  contains(path: VaultPath, options?: { followLast?: boolean }): Promise<boolean>;
  // Reports changes to anything in the folder until closed.
  watch(listener: (changes: readonly VaultChange[]) => void): Promise<{ close(): Promise<void> }>;
};

// A file as the bridge reads it: text (null when not UTF-8; such files are never indexed and never
// written), bytes, their SHA-256, mtime and size.
export type FileRead = {
  text: string | null;
  bytes: Uint8Array;
  hash: string;
  mtime: number;
  size: number;
  id?: string;
};

export async function readFileState(files: VaultFiles, path: VaultPath): Promise<FileRead | null> {
  const data = await files.read(path);
  if (!data) return null;
  return {
    text: decodeUtf8(data.bytes),
    bytes: data.bytes,
    hash: await hashOf(data.bytes),
    mtime: data.mtime,
    size: data.size,
    ...(data.id !== undefined ? { id: data.id } : {}),
  };
}

export async function writeIfUnchanged(
  files: VaultFiles,
  path: VaultPath,
  data: Uint8Array | string,
  seen: { mtime: number; size: number; id?: string } | null,
): Promise<{ mtime: number; size: number; id?: string } | null> {
  return files.replace(path, data, seen);
}

// For `replace`: whether a file is as it has to be.
export const mayReplace = (
  now: { mtime: number; size: number; id?: string } | null,
  seen: { mtime: number; size: number; id?: string } | null | undefined,
): boolean => {
  if (seen === undefined) return now !== null;
  // Another file of the same size, saved in the same millisecond.
  if (now?.id !== undefined && seen?.id !== undefined && now.id !== seen.id) return false;
  return isAsSeen(now, seen);
};

export function isAsSeen(
  now: { mtime: number; size: number } | null,
  seen: { mtime: number; size: number } | null,
): boolean {
  return now === null || seen === null
    ? now === seen
    : now.mtime === seen.mtime && now.size === seen.size;
}

export async function exists(files: VaultFiles, path: VaultPath): Promise<boolean> {
  return (await files.stat(path)) !== null;
}

export async function isDirectory(files: VaultFiles, path: VaultPath): Promise<boolean> {
  return (await files.stat(path))?.kind === "dir";
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Text of a UTF-8 file, keeping a BOM (offsets in @lydie/markdown are into this string). null when
// the bytes are not valid UTF-8.
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}
