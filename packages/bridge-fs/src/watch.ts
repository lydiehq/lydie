// Folder watching over the files port: changes are coalesced into batches of vault-relative paths.
// A batch that only removes things is held a little longer, so the other half of a rename (another
// program's move, a git checkout) lands in the same batch and the bridge can pair them.
import type { VaultFiles } from "./files.ts";
import { TEMP_MARKER } from "./paths.ts";

export type WatchBatch = { paths: Set<string>; rescan: boolean };

export type FolderWatcher = { close(): Promise<void>; pending(): boolean };

export type WatchOptions = {
  // Quiet time before a batch is delivered.
  debounceMs?: number;
  // Extra wait for batches that contain deletions only.
  renameWindowMs?: number;
};

// Never reported (globs for watchers that filter natively, such as @parcel/watcher).
export const IGNORED = [
  "**/.git",
  "**/node_modules",
  "**/.obsidian",
  `**/*${TEMP_MARKER}*`,
  "**/.DS_Store",
];

const IGNORED_NAMES = new Set([".git", "node_modules", ".obsidian"]);

// The same rule for implementations that report everything.
function ignored(path: string): boolean {
  if (path.includes(TEMP_MARKER)) return true;
  const names = path.split("/");
  return names.at(-1) === ".DS_Store" || names.some((n) => IGNORED_NAMES.has(n));
}

export async function watchFolder(
  files: VaultFiles,
  onBatch: (batch: WatchBatch) => void,
  options: WatchOptions = {},
): Promise<FolderWatcher> {
  const debounceMs = options.debounceMs ?? 75;
  const renameWindowMs = options.renameWindowMs ?? 300;
  let paths = new Set<string>();
  let rescan = false;
  let onlyDeletes = true;
  let firstAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const waited = Date.now() - firstAt;
    if (onlyDeletes && !rescan && waited < renameWindowMs) {
      timer = setTimeout(flush, renameWindowMs - waited);
      return;
    }
    const batch = { paths, rescan };
    paths = new Set();
    rescan = false;
    onlyDeletes = true;
    if (batch.paths.size > 0 || batch.rescan) onBatch(batch);
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  const subscription = await files.watch((changes) => {
    let any = false;
    for (const change of changes) {
      if (change.type === "rescan") {
        if (paths.size === 0 && !rescan) firstAt = Date.now();
        rescan = true;
        any = true;
        continue;
      }
      if (change.path === "" || ignored(change.path)) continue;
      if (paths.size === 0 && !rescan) firstAt = Date.now();
      paths.add(change.path);
      if (change.type !== "delete") onlyDeletes = false;
      any = true;
    }
    if (any) schedule();
  });

  return {
    pending: () => timer !== null,
    async close() {
      if (timer) clearTimeout(timer);
      timer = null;
      await subscription.close();
    },
  };
}
