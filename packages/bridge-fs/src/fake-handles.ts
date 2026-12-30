// An in-memory `FileSystemDirectoryHandle`, for running the handle files (`handle-files.ts`) under
// Bun, which has no OPFS. It follows the spec where the port depends on it: DOMException names,
// `createWritable` replacing the file only on `close`, a file that was replaced since `getFile`
// refusing to be read, `removeEntry` refusing a non-empty folder
// without `recursive`, and `move` (left out with `move: false`, as in browsers without it).
import type { DirectoryHandle, FileHandle, WritableFile } from "./handle-files.ts";

type FileNode = { kind: "file"; bytes: Uint8Array; mtime: number };
type DirNode = { kind: "dir"; children: Map<string, Node> };
type Node = FileNode | DirNode;

const fail = (name: string, message: string) => new DOMException(message, name);

function checkName(name: string): void {
  if (!name || name === "." || name === ".." || name.includes("/")) {
    throw new TypeError(`Name is not allowed: ${name}`);
  }
}

export type FakeDirectory = DirectoryHandle & {
  // Every file below, path → UTF-8 text.
  snapshot(): Record<string, string>;
};

export function fakeDirectoryHandle(
  // `beforeRead` runs between `getFile` and the read of its contents.
  options: { move?: boolean; beforeRead?: () => Promise<void> } = {},
): FakeDirectory {
  let clock = 0;
  const now = () => (clock = Math.max(Date.now(), clock + 1));
  const decoder = new TextDecoder();
  const withMove = options.move !== false;
  // Where each node sits, so a handle keeps working after its entry moved.
  const parents = new Map<Node, { dir: DirNode; name: string }>();
  const nodes = new WeakMap<FileHandle | DirectoryHandle, Node>();

  function locate(node: Node): { dir: DirNode; name: string } {
    const at = parents.get(node);
    if (!at || at.dir.children.get(at.name) !== node) {
      throw fail("NotFoundError", "the entry is gone");
    }
    return at;
  }

  function attach(dir: DirNode, name: string, node: Node): void {
    dir.children.set(name, node);
    parents.set(node, { dir, name });
  }

  function moveTo(node: Node, target: DirNode, name: string): void {
    checkName(name);
    const from = locate(node);
    if (target.children.has(name) && target.children.get(name) !== node) {
      const existing = target.children.get(name)!;
      if (existing.kind === "dir" || node.kind === "dir") {
        throw fail("InvalidModificationError", "the destination exists");
      }
    }
    from.dir.children.delete(from.name);
    attach(target, name, node);
  }

  function fileHandle(node: FileNode, name: string): FileHandle {
    const handle: FileHandle = {
      kind: "file",
      name,
      async getFile() {
        locate(node);
        const { bytes, mtime } = node;
        return {
          lastModified: mtime,
          size: bytes.byteLength,
          async arrayBuffer() {
            await options.beforeRead?.();
            if (node.bytes !== bytes) throw fail("NotReadableError", "the file was replaced");
            return bytes.slice().buffer as ArrayBuffer;
          },
        };
      },
      isSameEntry: async (other) => nodes.get(other) === node,
      async createWritable(): Promise<WritableFile> {
        locate(node);
        const parts: Uint8Array[] = [];
        let open = true;
        return {
          async write(data) {
            if (!open) throw new TypeError("closed");
            parts.push(data.slice());
          },
          async close() {
            if (!open) throw new TypeError("closed");
            open = false;
            const size = parts.reduce((n, p) => n + p.byteLength, 0);
            const bytes = new Uint8Array(size);
            let at = 0;
            for (const part of parts) {
              bytes.set(part, at);
              at += part.byteLength;
            }
            node.bytes = bytes;
            node.mtime = now();
          },
          async abort() {
            open = false;
          },
        };
      },
    };
    if (withMove) {
      handle.move = async (parent, name) => moveTo(node, dirOf(parent), name);
    }
    nodes.set(handle, node);
    return handle;
  }

  const dirs = new WeakMap<DirectoryHandle, DirNode>();
  function dirOf(handle: DirectoryHandle): DirNode {
    const node = dirs.get(handle);
    if (!node) throw new TypeError("not a handle of this file system");
    return node;
  }

  function dirHandle(node: DirNode, name: string, isRoot = false): DirectoryHandle {
    const live = () => {
      if (!isRoot) locate(node);
    };
    const handle: DirectoryHandle = {
      kind: "directory",
      name,
      async getDirectoryHandle(child, options) {
        live();
        checkName(child);
        const found = node.children.get(child);
        if (found?.kind === "file") throw fail("TypeMismatchError", "a file");
        if (found) return dirHandle(found, child);
        if (!options?.create) throw fail("NotFoundError", `no ${child}`);
        const dir: DirNode = { kind: "dir", children: new Map() };
        attach(node, child, dir);
        return dirHandle(dir, child);
      },
      async getFileHandle(child, options) {
        live();
        checkName(child);
        const found = node.children.get(child);
        if (found?.kind === "dir") throw fail("TypeMismatchError", "a folder");
        if (found) return fileHandle(found, child);
        if (!options?.create) throw fail("NotFoundError", `no ${child}`);
        const file: FileNode = { kind: "file", bytes: new Uint8Array(), mtime: now() };
        attach(node, child, file);
        return fileHandle(file, child);
      },
      async removeEntry(child, options) {
        live();
        checkName(child);
        const found = node.children.get(child);
        if (!found) throw fail("NotFoundError", `no ${child}`);
        if (found.kind === "dir" && found.children.size && !options?.recursive) {
          throw fail("InvalidModificationError", "not empty");
        }
        node.children.delete(child);
      },
      isSameEntry: async (other) => nodes.get(other) === node,
      async *entries() {
        live();
        for (const [child, found] of [...node.children]) {
          yield [child, found.kind === "file" ? fileHandle(found, child) : dirHandle(found, child)];
        }
      },
    };
    if (withMove && !isRoot) {
      handle.move = async (parent, newName) => moveTo(node, dirOf(parent), newName);
    }
    dirs.set(handle, node);
    nodes.set(handle, node);
    return handle;
  }

  const root: DirNode = { kind: "dir", children: new Map() };
  const handle = dirHandle(root, "", true);
  return Object.assign(handle, {
    snapshot() {
      const out: Record<string, string> = {};
      const walk = (dir: DirNode, prefix: string) => {
        for (const [name, node] of dir.children) {
          const path = prefix ? `${prefix}/${name}` : name;
          if (node.kind === "dir") walk(node, path);
          else out[path] = decoder.decode(node.bytes);
        }
      };
      walk(root, "");
      return Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
    },
  });
}
