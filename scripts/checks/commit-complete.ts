// What a commit by path would leave behind.
//
//   bun scripts/checks/commit-complete.ts <path>...    before `git commit -- <path>...`
//   bun scripts/checks/commit-complete.ts              what is staged
//
// Exits 1 when a package of the commit has other changed or untracked files, or when a file of the commit
// imports one that stays behind. Changed files elsewhere that use what is committed are only listed.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";

type Change = { path: string; staged: boolean; unstaged: boolean };
type Found = {
  committed: string[];
  // Paths that name no change.
  nothing: string[];
  // Changed since they were staged.
  halfStaged: string[];
  siblings: string[];
  imports: { from: string; to: string }[];
  users: { from: string; to: string }[];
};

const IMPORT =
  /(?:\b(?:import|export)\s+([\w\s{},*$]*?)\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bnew URL\(\s*)["'`]([^"'`\n]+)["'`]/g;
const REEXPORT =
  /\bexport\s+((?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\}))\s*from\s*["']([^"']+)["']/g;
const EXPORTED = /^export\s+(?:(?:type\s+)?\{[^}]*\}|[^\n]*)/gm;
const CODE = /\.(?:[cm]?[jt]sx?)$/;

const slashes = (path: string) => path.replaceAll("\\", "/");
const isUnder = (path: string, folder: string) =>
  folder === "." || path === folder || path.startsWith(`${folder}/`);

export function commitComplete(root: string, paths: readonly string[]): Found {
  const changes = readChanges(root);
  const asked = paths.map((path) => posix.normalize(slashes(path)).replace(/\/$/, ""));
  const isIn = ({ path, staged }: Change) =>
    asked.length > 0 ? asked.some((folder) => isUnder(path, folder)) : staged;
  const committed = changes.filter(isIn).map(({ path }) => path);
  const left = changes.filter((change) => !isIn(change)).map(({ path }) => path);
  const inCommit = new Set(committed);
  const isLeft = new Set(left);
  const changed = new Set(changes.map(({ path }) => path));
  // One whose package.json goes with the commit is still a package.
  const isPackage = (folder: string) => {
    const file = `${folder}/package.json`;
    return changed.has(file) || existsSync(join(root, file));
  };
  const packageOf = (path: string) => {
    let folder = posix.dirname(path);
    while (folder !== "." && !isPackage(folder)) folder = posix.dirname(folder);
    return folder;
  };
  const packages = new Set(committed.map((path) => packageOf(path)));
  const resolve = resolver(root);

  const uses = (files: readonly string[], isWanted: (path: string) => boolean) =>
    files.flatMap((from) => {
      const reached = [...resolve(from, IMPORT)].flatMap(([to, clauses]) => [
        to,
        ...reexported(to).filter((path) => clauses.some((clause) => gives(path, clause))),
      ]);
      return [...new Set(reached)].filter(isWanted).map((to) => ({ from, to }));
    });
  // Behind an index: what a package hands on from its other files.
  function reexported(path: string, seen = new Set<string>()): string[] {
    if (seen.has(path)) return [];
    seen.add(path);
    return [...resolve(path, REEXPORT).keys()].flatMap((to) => [to, ...reexported(to, seen)]);
  }
  // Whether a file has one of the names an import asks an index for. Without names it asks for all.
  function gives(path: string, clause: string): boolean {
    const names = /\{([^}]*)\}/.exec(clause)?.[1];
    if (names === undefined) return true;
    if (!CODE.test(path) || !isFile(join(root, path))) return false;
    const exports = readFileSync(join(root, path), "utf8").match(EXPORTED)?.join("\n") ?? "";
    return names
      .split(",")
      .map(
        (name) =>
          name
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s/)[0]!,
      )
      .some(
        (name) => name && new RegExp(`(?<![\\w$])${RegExp.escape(name)}(?![\\w$])`).test(exports),
      );
  }

  return {
    committed,
    nothing: asked.filter((folder) => !changes.some(({ path }) => isUnder(path, folder))),
    halfStaged:
      asked.length > 0 ? [] : changes.filter((c) => c.staged && c.unstaged).map((c) => c.path),
    siblings: left.filter((path) => packages.has(packageOf(path))),
    imports: uses(committed, (path) => isLeft.has(path)),
    users: uses(
      left.filter((path) => !packages.has(packageOf(path))),
      (path) => inCommit.has(path),
    ),
  };
}

export const isComplete = ({ committed, nothing, halfStaged, siblings, imports }: Found) =>
  committed.length > 0 && ![nothing, halfStaged, siblings, imports].some((list) => list.length > 0);

function readChanges(root: string): Change[] {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    ["git", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
    { cwd: root },
  );
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((line) => ({
      path: line.slice(3),
      staged: !" ?".includes(line[0]!),
      unstaged: line[1] !== " ",
    }));
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

// The files that what `pattern` finds in a file leads to, with what is asked of each. A file that is gone is still named: its import is
// broken by the commit that takes it away.
function resolver(root: string) {
  const own = new Map<string, { folder: string; exports: unknown }>();
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "-co", "--exclude-standard", "*package.json"],
    {
      cwd: root,
    },
  );
  for (const path of listed.stdout.toString().split("\0").filter(Boolean)) {
    if (!isFile(join(root, path))) continue;
    const { name, exports } = JSON.parse(readFileSync(join(root, path), "utf8")) as {
      name?: string;
      exports?: unknown;
    };
    if (name?.startsWith("@")) own.set(name, { folder: posix.dirname(path), exports });
  }

  const written = (path: string) => {
    const tries = ["", ".ts", ".tsx", ".js", ".json", "/index.ts", "/index.tsx"].map(
      (end) => path + end,
    );
    return tries.find((each) => isFile(join(root, each))) ?? path;
  };
  const target = (from: string, name: string): string | null => {
    if (name.startsWith(".")) return written(posix.join(posix.dirname(from), name.split("?")[0]!));
    const [scope, short, ...rest] = name.split("/");
    const found = own.get(`${scope}/${short}`);
    if (!found) return null;
    const entry = exported(found.exports, rest.length > 0 ? `./${rest.join("/")}` : ".");
    return entry && written(posix.join(found.folder, entry));
  };
  return (from: string, pattern: RegExp): Map<string, string[]> => {
    const file = join(root, from);
    const found = new Map<string, string[]>();
    if (!CODE.test(from) || !isFile(file)) return found;
    for (const [, clause = "", name] of readFileSync(file, "utf8").matchAll(pattern)) {
      const to = target(from, name!);
      if (to) found.set(to, [...(found.get(to) ?? []), clause]);
    }
    return found;
  };
}

function exported(exports: unknown, name: string): string | null {
  const first = (value: unknown): string | null => {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return null;
    for (const each of Object.values(value)) {
      const found = first(each);
      if (found) return found;
    }
    return null;
  };
  if (typeof exports === "string") return name === "." ? exports : null;
  if (!exports || typeof exports !== "object") return null;
  const map = exports as Record<string, unknown>;
  if (map[name] !== undefined) return first(map[name]);
  for (const [key, value] of Object.entries(map)) {
    const [before, after] = key.split("*");
    if (after === undefined || !name.startsWith(before!) || !name.endsWith(after)) continue;
    return (
      first(value)?.replaceAll("*", name.slice(before!.length, name.length - after.length)) ?? null
    );
  }
  return null;
}

if (import.meta.main) {
  const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const root = top || dirname(import.meta.dir);
  const prefix = Bun.spawnSync(["git", "rev-parse", "--show-prefix"]).stdout.toString().trim();
  const found = commitComplete(
    root,
    process.argv.slice(2).map((path) => posix.join(prefix, slashes(path))),
  );
  const say = (title: string, lines: readonly string[]) => {
    if (lines.length > 0) console.log(`${title}\n${lines.map((line) => `  ${line}`).join("\n")}\n`);
  };
  const arrow = ({ from, to }: { from: string; to: string }) => `${from} -> ${to}`;
  say("No change at:", found.nothing);
  say("Changed again since they were staged:", found.halfStaged);
  say("Imported by the commit, and not in it:", found.imports.map(arrow));
  say("Changed in the same packages, and not in the commit:", found.siblings);
  say(
    "Changed elsewhere, and using what is in the commit (look whether they belong to it):",
    found.users.map(arrow),
  );
  const ok = isComplete(found);
  console.log(`${found.committed.length} files, ${ok ? "complete" : "NOT complete"}`);
  process.exit(ok ? 0 : 1);
}
