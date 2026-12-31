// Walks a vault folder (or part of it) and lists its documents: Markdown files and folders.
import type { VaultFiles, VaultStat } from "./files.ts";
import { baseName, filePath, isHiddenName, joinKey, MD, TEMP_MARKER } from "./paths.ts";
import { mapLimit } from "./queue.ts";

export type DiskEntry = {
  key: string;
  // The Markdown file `<key>.md`, if there is one.
  file: { mtime: number; size: number; id?: string } | null;
  // Whether the folder `<key>/` exists.
  dir: boolean;
  // Names of the `.base` files directly inside the folder (a database's definition, see databases.ts).
  bases?: string[];
};

export type ScanOptions = {
  // Keys never indexed (exclude patterns, the attachments folder).
  excluded: (key: string) => boolean;
  // Delete leftover temp files of interrupted writes while walking.
  cleanTemp?: boolean;
  // Receives the names of the `.base` files at the top of the vault, which no folder carries.
  rootBases?: string[];
  // Receives the folders listed, with their mtime before that (see `unchanged`).
  dirs?: Map<string, number>;
};

// Lists the documents at and under `start` ("" for the whole vault). `start` itself is included
// unless it is the vault root. Hidden names are skipped everywhere except that `start` may be
// inside a hidden folder (the trash is scanned this way).
export async function scan(
  files: VaultFiles,
  start: string,
  options: ScanOptions,
): Promise<Map<string, DiskEntry>> {
  const out = new Map<string, DiskEntry>();
  const entry = (key: string) => {
    let e = out.get(key);
    if (!e) {
      e = { key, file: null, dir: false };
      out.set(key, e);
    }
    return e;
  };

  async function walk(dirKey: string): Promise<void> {
    if (options.dirs) options.dirs.set(dirKey, (await files.stat(dirKey))?.mtime ?? -1);
    const dirents = await files.list(dirKey);
    if (!dirents) return;
    // Leftovers of interrupted atomic writes (not recursive: the walk visits every folder).
    if (options.cleanTemp) {
      await Promise.all(
        dirents
          .filter((d) => d.name.includes(TEMP_MARKER))
          .map((d) => files.remove(joinKey(dirKey, d.name))),
      );
    }
    const subdirs: string[] = [];
    const stats: Promise<void>[] = [];
    for (const d of dirents) {
      if (isHiddenName(d.name)) continue;
      // Symlinks are skipped: they could point outside the vault or loop.
      if (d.kind === "dir") {
        const key = joinKey(dirKey, d.name);
        if (options.excluded(key)) continue;
        entry(key).dir = true;
        subdirs.push(key);
      } else if (d.kind === "file" && d.name.endsWith(".base")) {
        if (dirKey === "") options.rootBases?.push(d.name);
        else (entry(dirKey).bases ??= []).push(d.name);
      } else if (d.kind === "file" && d.name.endsWith(MD) && d.name.length > MD.length) {
        const key = joinKey(dirKey, d.name.slice(0, -MD.length));
        if (options.excluded(key)) continue;
        stats.push(
          files.stat(joinKey(dirKey, d.name)).then((info) => {
            if (info) entry(key).file = fileOf(info);
          }),
        );
      }
    }
    await Promise.all(stats);
    await Promise.all(subdirs.map(walk));
  }

  if (start === "") {
    await walk("");
    return out;
  }
  // The start key itself: its file and folder.
  if (!isHiddenName(baseName(start)) || start.startsWith(".")) {
    const [file, dir] = await Promise.all([files.stat(filePath(start)), files.stat(start)]);
    if (file?.kind === "file") entry(start).file = fileOf(file);
    if (dir?.kind === "dir") {
      entry(start).dir = true;
      await walk(start);
    }
  }
  return out;
}

// Whether nothing was added to, moved between or taken from the folders of a scan since it listed
// them. Always true where folders have no mtime.
export async function unchanged(
  files: VaultFiles,
  dirs: ReadonlyMap<string, number>,
): Promise<boolean> {
  const same = await mapLimit([...dirs], 32, async ([dir, mtime]) => {
    return ((await files.stat(dir))?.mtime ?? -1) === mtime;
  });
  return !same.includes(false);
}

function fileOf(info: VaultStat): NonNullable<DiskEntry["file"]> {
  return { mtime: info.mtime, size: info.size, ...(info.id !== undefined ? { id: info.id } : {}) };
}
