// The files port in memory, for tests: a folder that lives in this process only. Same semantics as
// the Node implementation (paths, missing files, moves that refuse to overwrite), except that
// names are case-sensitive, as on Linux. Every change, through the port or through the helpers
// below, is reported to watchers, as a real watcher reports a program's own writes too. A test plays
// "another program" by calling the same methods.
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

type FileNode = { kind: "file"; bytes: Uint8Array; mtime: number };
type DirNode = { kind: "dir"; children: Map<string, Node>; mtime: number };
type Node = FileNode | DirNode;

export type MemoryVaultFiles = VaultFiles & {
  // Every file (path → UTF-8 text), sorted; `.lydie/` only with `lydie`.
  snapshot(options?: { lydie?: boolean }): Record<string, string>;
  // Whether something is watching (a vault with `watch` on).
  readonly watching: boolean;
};

const encoder = new TextEncoder();
const lossy = new TextDecoder();

function fsError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

// Splits a vault path into names, refusing paths that leave the folder.
function namesOf(path: VaultPath): string[] {
  const out: string[] = [];
  for (const name of path.split("/")) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      if (!out.length) throw fsError("EINVAL", `outside the folder: ${path}`);
      out.pop();
    } else {
      out.push(name);
    }
  }
  return out;
}

export function memoryVaultFiles(
  initial: Record<string, string | Uint8Array> = {},
): MemoryVaultFiles {
  let clock = 0;
  // Strictly increasing whole milliseconds, so every write changes the mtime as a disk would.
  const now = () => (clock = Math.max(Date.now(), clock + 1));
  const root: DirNode = { kind: "dir", children: new Map(), mtime: now() };
  const listeners = new Set<(changes: readonly VaultChange[]) => void>();
  const emit = (type: "create" | "update" | "delete", names: string[]) => {
    const change: VaultChange = { type, path: names.join("/") };
    for (const listener of listeners) listener([change]);
  };

  // The node at `names`; undefined when missing or when a parent is a file (ENOTDIR).
  const find = (names: string[]): Node | undefined => {
    let node: Node = root;
    for (const name of names) {
      if (node.kind !== "dir") return undefined;
      const next: Node | undefined = node.children.get(name);
      if (!next) return undefined;
      node = next;
    }
    return node;
  };
  const parentOf = (names: string[]): DirNode | undefined => {
    const parent = find(names.slice(0, -1));
    return parent?.kind === "dir" ? parent : undefined;
  };
  const mkdirs = (names: string[]): DirNode => {
    let node: DirNode = root;
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      const next = node.children.get(name);
      if (!next) {
        const dir: DirNode = { kind: "dir", children: new Map(), mtime: now() };
        node.children.set(name, dir);
        node.mtime = dir.mtime;
        emit("create", names.slice(0, i + 1));
        node = dir;
      } else if (next.kind === "dir") {
        node = next;
      } else {
        throw fsError("EEXIST", `a file is in the way: ${names.slice(0, i + 1).join("/")}`);
      }
    }
    return node;
  };
  const statOf = (node: Node): VaultStat =>
    node.kind === "file"
      ? { kind: "file", mtime: node.mtime, size: node.bytes.byteLength }
      : { kind: "dir", mtime: node.mtime, size: 0 };
  const fileAt = (path: VaultPath): FileNode | null => {
    const node = find(namesOf(path));
    if (!node) return null;
    if (node.kind === "dir") throw fsError("EISDIR", `a folder: ${path}`);
    return node;
  };
  const detach = (names: string[]) => {
    const parent = parentOf(names);
    if (!parent) return;
    parent.children.delete(names.at(-1)!);
    parent.mtime = now();
  };

  const writeNow = (path: VaultPath, data: Uint8Array | string) => {
    const names = namesOf(path);
    if (!names.length) throw fsError("EISDIR", "the folder itself");
    const parent = mkdirs(names.slice(0, -1));
    const name = names.at(-1)!;
    const existing = parent.children.get(name);
    if (existing?.kind === "dir") throw fsError("EISDIR", `a folder: ${path}`);
    const bytes = typeof data === "string" ? encoder.encode(data) : data.slice();
    const node: FileNode = { kind: "file", bytes, mtime: now() };
    parent.children.set(name, node);
    parent.mtime = node.mtime;
    emit(existing ? "update" : "create", names);
    return { mtime: node.mtime, size: bytes.byteLength };
  };

  const files: MemoryVaultFiles = {
    async stat(path) {
      const node = find(namesOf(path));
      return node ? statOf(node) : null;
    },
    async list(dir) {
      const node = find(namesOf(dir));
      if (node?.kind !== "dir") return null;
      return [...node.children].map(([name, child]): VaultDirEntry => ({ name, kind: child.kind }));
    },
    async read(path): Promise<VaultFileData | null> {
      const node = fileAt(path);
      if (!node) return null;
      return { bytes: node.bytes.slice(), mtime: node.mtime, size: node.bytes.byteLength };
    },
    async readText(path) {
      const node = fileAt(path);
      return node ? lossy.decode(node.bytes) : null;
    },
    write: async (path, data) => writeNow(path, data),
    async replace(path, data, seen) {
      const node = fileAt(path);
      return mayReplace(node && { mtime: node.mtime, size: node.bytes.byteLength }, seen)
        ? writeNow(path, data)
        : null;
    },
    async move(from, to) {
      const a = namesOf(from);
      const b = namesOf(to);
      if (a.join("/") === b.join("/")) return true;
      const node = find(a);
      if (!node || !a.length) return false;
      const fromPath = a.join("/");
      const toPath = b.join("/");
      if (fromPath.toLowerCase() !== toPath.toLowerCase() && find(b)) {
        throw new Error(`Refusing to overwrite ${toPath}`);
      }
      if (!b.length || toPath.startsWith(`${fromPath}/`)) {
        throw fsError("EINVAL", `cannot move ${fromPath} into itself`);
      }
      const parent = mkdirs(b.slice(0, -1));
      detach(a);
      parent.children.set(b.at(-1)!, node);
      parent.mtime = now();
      emit("delete", a);
      emit("create", b);
      return true;
    },
    async remove(path, options) {
      const names = namesOf(path);
      const node = find(names);
      if (!node) return;
      if (!names.length) throw fsError("EPERM", "the folder itself");
      if (node.kind === "dir" && !options?.recursive) throw fsError("EISDIR", `a folder: ${path}`);
      detach(names);
      emit("delete", names);
    },
    async removeIfEmpty(dir) {
      const names = namesOf(dir);
      const node = find(names);
      // As on disk: nothing there, or a file in the way, counts as gone.
      if (node?.kind !== "dir") return true;
      if (!names.length) return false;
      if ([...node.children.keys()].some((n) => n !== ".DS_Store")) return false;
      detach(names);
      emit("delete", names);
      return true;
    },
    async mkdir(path) {
      mkdirs(namesOf(path));
    },
    // No links in memory: a plain path never leaves the folder.
    contains: async (path) => isPlainRelativePath(path),
    async watch(listener) {
      listeners.add(listener);
      return {
        close: async () => {
          listeners.delete(listener);
        },
      };
    },
    snapshot(options = {}) {
      const out: Record<string, string> = {};
      const walk = (dir: DirNode, prefix: string) => {
        for (const [name, node] of dir.children) {
          const path = prefix ? `${prefix}/${name}` : name;
          if (!options.lydie && path === ".lydie") continue;
          if (node.kind === "dir") walk(node, path);
          else out[path] = lossy.decode(node.bytes);
        }
      };
      walk(root, "");
      return Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
    },
    get watching() {
      return listeners.size > 0;
    },
  };

  for (const [path, content] of Object.entries(initial)) {
    if (path.endsWith("/")) mkdirs(namesOf(path));
    else writeNow(path, content);
  }
  return files;
}
