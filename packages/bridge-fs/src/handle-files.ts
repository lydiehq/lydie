// The files port over the File System API's directory handles: OPFS
// (`navigator.storage.getDirectory()`) or a folder the person picked (`showDirectoryPicker`). The
// handle types are the parts this uses, so the package needs no DOM types and tests pass a fake.
// `createWritable()` replaces a file only when closed, which makes writes atomic. Handles cannot
// move everywhere (folders especially): a move is then a copy and a delete. Nothing reports
// changes made by other pages, so `watch` hears this port's own changes only and one page at a
// time may write a folder. Folders have no mtime here (0).
import { mayReplace } from "./files.ts";
import type {
  VaultChange,
  VaultDirEntry,
  VaultFileData,
  VaultFiles,
  VaultPath,
  VaultStat,
} from "./files.ts";
import { isPlainRelativePath } from "./paths.ts";

export type WritableFile = {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
};

export type FileHandle = {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<{
    readonly lastModified: number;
    readonly size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
  createWritable(): Promise<WritableFile>;
  isSameEntry(other: FileHandle | DirectoryHandle): Promise<boolean>;
  move?(parent: DirectoryHandle, name: string): Promise<void>;
};

export type DirectoryHandle = {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, FileHandle | DirectoryHandle]>;
  isSameEntry(other: FileHandle | DirectoryHandle): Promise<boolean>;
  move?(parent: DirectoryHandle, name: string): Promise<void>;
};

type Entry = { kind: "file"; handle: FileHandle } | { kind: "dir"; handle: DirectoryHandle };

const encoder = new TextEncoder();
const lossy = new TextDecoder();

function fsError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

const named = (error: unknown, ...names: string[]) =>
  error instanceof Error && names.includes(error.name);

// Lookups: nothing there, or a file where a folder was expected (or the other way round).
const isMissing = (error: unknown) => named(error, "NotFoundError", "TypeMismatchError");

const READ_TRIES = 5;

// A file replaced after `getFile()` cannot be read through it (NotReadableError): get it again.
async function contentsOf(handle: FileHandle): Promise<{ bytes: Uint8Array; mtime: number }> {
  for (let attempt = 1; ; attempt++) {
    const file = await handle.getFile();
    try {
      return { bytes: new Uint8Array(await file.arrayBuffer()), mtime: file.lastModified };
    } catch (error) {
      if (attempt === READ_TRIES || !named(error, "NotReadableError")) throw error;
    }
  }
}

function namesOf(path: VaultPath): string[] {
  const names = path.split("/").filter((name) => name !== "" && name !== ".");
  if (names.includes("..")) throw fsError("EINVAL", `outside the folder: ${path}`);
  return names;
}

export function handleVaultFiles(root: DirectoryHandle): VaultFiles {
  const listeners = new Set<(changes: readonly VaultChange[]) => void>();
  const emit = (type: "create" | "update" | "delete", names: string[]) => {
    if (!listeners.size) return;
    const change: VaultChange = { type, path: names.join("/") };
    for (const listener of listeners) listener([change]);
  };

  // The file handles of the folders listed last, for the `stat` of each file that follows a
  // listing (a scan): one call per file instead of a walk down from the root. A handle names a
  // path, so one that outlived its file fails and the walk answers.
  const listed = new Map<string, FileHandle>();
  const LISTED_MAX = 50_000;

  async function dirAt(names: string[]): Promise<DirectoryHandle | null> {
    let dir = root;
    for (const name of names) {
      try {
        dir = await dir.getDirectoryHandle(name);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    }
    return dir;
  }

  async function mkdirs(names: string[]): Promise<DirectoryHandle> {
    let dir = root;
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      try {
        dir = await dir.getDirectoryHandle(name);
        continue;
      } catch (error) {
        if (named(error, "TypeMismatchError")) {
          throw fsError("EEXIST", `a file is in the way: ${names.slice(0, i + 1).join("/")}`);
        }
        if (!named(error, "NotFoundError")) throw error;
      }
      dir = await dir.getDirectoryHandle(name, { create: true });
      emit("create", names.slice(0, i + 1));
    }
    return dir;
  }

  async function entryIn(dir: DirectoryHandle, name: string): Promise<Entry | null> {
    try {
      return { kind: "file", handle: await dir.getFileHandle(name) };
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    try {
      return { kind: "dir", handle: await dir.getDirectoryHandle(name) };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function entryAt(names: string[]): Promise<Entry | null> {
    if (!names.length) return { kind: "dir", handle: root };
    const parent = await dirAt(names.slice(0, -1));
    return parent ? entryIn(parent, names.at(-1)!) : null;
  }

  async function fileAt(path: VaultPath): Promise<FileHandle | null> {
    const entry = await entryAt(namesOf(path));
    if (!entry) return null;
    if (entry.kind === "dir") throw fsError("EISDIR", `a folder: ${path}`);
    return entry.handle;
  }

  async function writeTo(file: FileHandle, bytes: Uint8Array): Promise<void> {
    const writable = await file.createWritable();
    try {
      await writable.write(bytes);
    } catch (error) {
      await writable.abort(error).catch(() => {});
      throw error;
    }
    await writable.close();
  }

  async function copy(entry: Entry, parent: DirectoryHandle, name: string): Promise<void> {
    if (entry.kind === "file") {
      const { bytes } = await contentsOf(entry.handle);
      await writeTo(await parent.getFileHandle(name, { create: true }), bytes);
      return;
    }
    const dir = await parent.getDirectoryHandle(name, { create: true });
    for await (const [childName, child] of entry.handle.entries()) {
      await copy(
        child.kind === "file"
          ? { kind: "file", handle: child }
          : { kind: "dir", handle: child as DirectoryHandle },
        dir,
        childName,
      );
    }
  }

  return {
    async stat(path): Promise<VaultStat | null> {
      const names = namesOf(path);
      const key = names.join("/");
      const known = listed.get(key);
      if (known) {
        listed.delete(key);
        const file = await known.getFile().catch(() => null);
        if (file) return { kind: "file", mtime: file.lastModified, size: file.size };
      }
      const entry = await entryAt(names);
      if (!entry) return null;
      if (entry.kind === "dir") return { kind: "dir", mtime: 0, size: 0 };
      const file = await entry.handle.getFile();
      return { kind: "file", mtime: file.lastModified, size: file.size };
    },

    async list(dir) {
      const names = namesOf(dir);
      const handle = await dirAt(names);
      if (!handle) return null;
      const out: VaultDirEntry[] = [];
      if (listed.size > LISTED_MAX) listed.clear();
      for await (const [name, child] of handle.entries()) {
        out.push({ name, kind: child.kind === "file" ? "file" : "dir" });
        if (child.kind === "file") listed.set([...names, name].join("/"), child);
      }
      return out;
    },

    async read(path): Promise<VaultFileData | null> {
      const handle = await fileAt(path);
      if (!handle) return null;
      const { bytes, mtime } = await contentsOf(handle);
      return { bytes, mtime, size: bytes.byteLength };
    },

    async readText(path) {
      const handle = await fileAt(path);
      if (!handle) return null;
      return lossy.decode((await contentsOf(handle)).bytes);
    },

    async write(path, data) {
      const names = namesOf(path);
      if (!names.length) throw fsError("EISDIR", "the folder itself");
      const parent = await mkdirs(names.slice(0, -1));
      const name = names.at(-1)!;
      const existing = await entryIn(parent, name);
      if (existing?.kind === "dir") throw fsError("EISDIR", `a folder: ${path}`);
      const file = existing?.handle ?? (await parent.getFileHandle(name, { create: true }));
      await writeTo(file, typeof data === "string" ? encoder.encode(data) : data);
      const written = await file.getFile();
      emit(existing ? "update" : "create", names);
      return { mtime: written.lastModified, size: written.size };
    },

    async replace(path, data, seen) {
      const names = namesOf(path);
      const file = await fileAt(path);
      const now = await file?.getFile();
      const shape = now ? { mtime: now.lastModified, size: now.size } : null;
      if (!mayReplace(shape, seen)) return null;
      if (!file) return this.write(path, data);
      await writeTo(file, typeof data === "string" ? encoder.encode(data) : data);
      const written = await file.getFile();
      emit("update", names);
      return { mtime: written.lastModified, size: written.size };
    },

    async move(from, to) {
      const a = namesOf(from);
      const b = namesOf(to);
      if (a.join("/") === b.join("/")) return true;
      if (!a.length) return false;
      const entry = await entryAt(a);
      if (!entry) return false;
      const fromPath = a.join("/");
      const toPath = b.join("/");
      if (!b.length || toPath.startsWith(`${fromPath}/`)) {
        throw fsError("EINVAL", `cannot move ${fromPath} into itself`);
      }
      // Where names ignore case, a case-only rename finds `from` itself at `to`. OPFS is
      // case-sensitive: there it can be another file.
      const existing = await entryAt(b);
      if (existing && !(await existing.handle.isSameEntry(entry.handle))) {
        throw new Error(`Refusing to overwrite ${toPath}`);
      }
      const target = await mkdirs(b.slice(0, -1));
      const source = (await dirAt(a.slice(0, -1)))!;
      const name = b.at(-1)!;
      let moved = false;
      if (entry.handle.move) {
        try {
          await entry.handle.move(target, name);
          moved = true;
        } catch (error) {
          if (!named(error, "NotSupportedError", "TypeError")) throw error;
        }
      }
      if (!moved) {
        // A case-only rename cannot copy onto itself where names ignore case.
        const via = fromPath.toLowerCase() === toPath.toLowerCase() ? `${name}.lydie-move` : name;
        await copy(entry, target, via);
        await source.removeEntry(a.at(-1)!, { recursive: true });
        if (via !== name) {
          await copy((await entryIn(target, via))!, target, name);
          await target.removeEntry(via, { recursive: true });
        }
      }
      emit("delete", a);
      emit("create", b);
      return true;
    },

    async remove(path, options) {
      const names = namesOf(path);
      if (!names.length) throw fsError("EPERM", "the folder itself");
      const parent = await dirAt(names.slice(0, -1));
      const entry = parent ? await entryIn(parent, names.at(-1)!) : null;
      if (!parent || !entry) return;
      if (entry.kind === "dir" && !options?.recursive) throw fsError("EISDIR", `a folder: ${path}`);
      try {
        await parent.removeEntry(names.at(-1)!, { recursive: entry.kind === "dir" });
      } catch (error) {
        if (!named(error, "NotFoundError")) throw error;
      }
      emit("delete", names);
    },

    async removeIfEmpty(dir) {
      const names = namesOf(dir);
      const entry = await entryAt(names);
      // As on disk: nothing there, or a file in the way, counts as gone.
      if (entry?.kind !== "dir") return true;
      if (!names.length) return false;
      for await (const [name] of entry.handle.entries()) if (name !== ".DS_Store") return false;
      const parent = (await dirAt(names.slice(0, -1)))!;
      await parent.removeEntry(names.at(-1)!, { recursive: true });
      emit("delete", names);
      return true;
    },

    async mkdir(path) {
      await mkdirs(namesOf(path));
    },

    // Handles have no links: a plain path never leaves the folder.
    contains: async (path) => isPlainRelativePath(path),

    async watch(listener) {
      listeners.add(listener);
      return {
        close: async () => {
          listeners.delete(listener);
        },
      };
    },
  };
}
