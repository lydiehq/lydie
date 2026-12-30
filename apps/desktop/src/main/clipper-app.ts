// What the web clipper may do in the app (Electron-free, unit-tested): list the folders the person
// has opened, and add a clip to one's inbox through that folder's vault, the same one its windows
// use, so the file bridge writing the folder is always this process's. A folder is only reachable
// while it is open in a window or on the recent list; anything else is "not found".
import { createHash } from "node:crypto";
import { sep } from "node:path";

import { CLIPPER_NATIVE_MAX_FILE, isAttachableContentType } from "@lydie/contract";
import type { Actor, FolderDestination, NativeCaptured, NativeDestinations } from "@lydie/contract";
import type { Blob, Runtime } from "@lydie/runtime";

import type { ClipperApp, ClipperCapture, ClipperUpload } from "./clipper-server.ts";
import { ClipperError } from "./clipper-server.ts";

// How clips are recorded: the activity log names it "Web Clipper".
export const CLIPPER_ACTOR: Actor = {
  type: "agent",
  app: "web-clipper",
  id: "web-clipper",
  onBehalfOf: "local",
};

// A vault the clipper holds is kept open this long after its last clip, so a few clips in a row
// don't each open and index the folder.
export const VAULT_IDLE_MS = 2 * 60_000;

export type ClipperVault = { workspaceId: string; runtime: Runtime; blob: Blob };

export type ClipperAppOptions = {
  version: string;
  home: string;
  locked(): boolean;
  // Folders windows show now, the last focused first.
  openFolders(): string[];
  // The recent list, newest first (`StateStore`).
  recentFolders(): { id: string; name: string }[];
  isDirectory(path: string): boolean;
  // The folder's vault once indexed (writes wait for the index), kept open for `holder`.
  acquire(folder: string, holder: string): Promise<ClipperVault>;
  release(holder: string): Promise<void> | void;
  show(folder: string): Promise<void>;
  setTimer?: (fn: () => void, ms: number) => { unref?(): void };
  clearTimer?: (timer: unknown) => void;
};

export const folderId = (path: string) =>
  createHash("sha256").update(path).digest("base64url").slice(0, 22);

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function shortPath(path: string, home: string): string {
  if (home && (path === home || path.startsWith(home + sep) || path.startsWith(`${home}/`))) {
    return `~${path.slice(home.length)}`;
  }
  return path;
}

export function createClipperApp(options: ClipperAppOptions): ClipperApp & {
  // The folders as the relay shows them while the app is not running (none while locked).
  cached(): NativeDestinations;
  close(): Promise<void>;
} {
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  const held = new Map<string, unknown>();

  const list = (): { path: string; destination: FolderDestination }[] => {
    const open = options.openFolders();
    const seen = new Set<string>();
    const result: { path: string; destination: FolderDestination }[] = [];
    const add = (path: string, name: string, isOpen: boolean) => {
      if (seen.has(path)) return;
      seen.add(path);
      if (!isOpen && !options.isDirectory(path)) return;
      result.push({
        path,
        destination: {
          id: folderId(path),
          name,
          path: shortPath(path, options.home),
          open: isOpen,
        },
      });
    };
    for (const path of open) add(path, baseName(path), true);
    for (const recent of options.recentFolders()) add(recent.id, recent.name, false);
    return result;
  };

  const resolve = (id: string) => {
    const found = list().find((entry) => entry.destination.id === id);
    if (!found) {
      throw new ClipperError("not-found", "That folder is no longer in Lydie. Pick another one.");
    }
    return found;
  };

  const holderOf = (path: string) => `clipper:${path}`;
  const keep = (path: string) => {
    const holder = holderOf(path);
    const previous = held.get(holder);
    if (previous) clearTimer(previous);
    const timer = setTimer(() => {
      held.delete(holder);
      void options.release(holder);
    }, VAULT_IDLE_MS);
    (timer as { unref?(): void }).unref?.();
    held.set(holder, timer);
  };

  return {
    version: options.version,
    locked: () => options.locked(),
    folders: async () => list().map((entry) => entry.destination),
    cached: () =>
      options.locked()
        ? { locked: true, folders: [] }
        : {
            locked: false,
            folders: list().map((entry) => ({ ...entry.destination, open: false })),
          },
    async upload(id: string, file: ClipperUpload): Promise<void> {
      const { path } = resolve(id);
      if (!isAttachableContentType(file.contentType) || !file.contentType.startsWith("image/")) {
        throw new ClipperError("bad-request", "Only a clip's images can be stored.");
      }
      if (file.bytes.byteLength > CLIPPER_NATIVE_MAX_FILE) {
        throw new ClipperError("bad-request", "The file is too large.");
      }
      if (createHash("sha256").update(file.bytes).digest("hex") !== file.sha256) {
        throw new ClipperError("bad-request", "The file does not match its SHA-256.");
      }
      try {
        const vault = await options.acquire(path, holderOf(path));
        await vault.blob.put(file.sha256, file.bytes, file.contentType);
      } finally {
        keep(path);
      }
    },
    async capture(id: string, capture: ClipperCapture): Promise<NativeCaptured> {
      const { path, destination } = resolve(id);
      let result;
      try {
        const vault = await options.acquire(path, holderOf(path));
        // A capture can only name files an upload stored: a row without its bytes is a broken file.
        for (const file of capture.attachments ?? []) {
          const stored = vault.blob.has
            ? await vault.blob.has(file.sha256)
            : (await vault.blob.get(file.sha256)) !== null;
          if (!stored) {
            throw new ClipperError("bad-request", `${file.filename} was not uploaded.`);
          }
        }
        const ops = vault.runtime.as(CLIPPER_ACTOR, ["inbox:write"]);
        result = await ops.inbox.capture({ ...capture, workspaceId: vault.workspaceId });
      } finally {
        keep(path);
      }
      return {
        documentId: result.documentId,
        inboxId: result.inboxId,
        title: capture.title ?? capture.markdown.split("\n")[0]!.slice(0, 80),
        inbox: result.destination?.title ?? capture.inbox,
        folder: { id: destination.id, name: destination.name },
      };
    },
    async show(id: string) {
      await options.show(resolve(id).path);
    },
    async close() {
      for (const [holder, timer] of held) {
        clearTimer(timer);
        await options.release(holder);
      }
      held.clear();
    },
  };
}
