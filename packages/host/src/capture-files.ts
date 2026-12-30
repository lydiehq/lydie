// The folder an app shares with its share extension and widgets, as the queue reads it. The extension
// writes an item whole under a dotted name and renames it when it is complete (CaptureQueue.swift).
import type { QueueFiles } from "./capture-queue.ts";

// Paths are inside the shared folder: "queue/<item>/item.json".
export type SharedFolder = {
  // Empty where there is no such folder.
  list(path: string): Promise<{ name: string; isFolder: boolean }[]>;
  read(path: string): Promise<Uint8Array | null>;
  // Moved into place whole, with the folders it is in.
  write(path: string, data: Uint8Array): Promise<void>;
  move(from: string, to: string): Promise<void>;
  // Nothing there is fine.
  remove(path: string): Promise<void>;
};

const QUEUE = "queue";
const DESCRIPTION = "item.json";
const DAY_SECONDS = 86_400;
const REMOVED = ".gone-";
// An item the extension is still writing: `.new-<seconds>-<id>`.
const UNFINISHED = /^\.new-(\d+)-/;

export function createQueueFiles(
  folder: SharedFolder,
  options: {
    // The image at a path in the shared folder as a JPEG, upright.
    asJpeg(path: string): Promise<Uint8Array>;
    now?: () => number;
  },
): QueueFiles {
  const { asJpeg, now = Date.now } = options;
  const decoder = new TextDecoder();
  return {
    async list() {
      const entries = [];
      for (const { name, isFolder } of await folder.list(QUEUE)) {
        if (!isFolder) continue;
        const path = `${QUEUE}/${name}`;
        const begun = UNFINISHED.exec(name)?.[1];
        const isLeftOver = begun
          ? now() / 1000 - Number(begun) > DAY_SECONDS
          : name.startsWith(REMOVED);
        if (isLeftOver) await folder.remove(path);
        if (name.startsWith(".")) continue;
        const description = await folder.read(`${path}/${DESCRIPTION}`).catch(() => null);
        entries.push({ id: name, json: description && decoder.decode(description) });
      }
      return entries;
    },
    read: (itemId, fileId) => folder.read(`${QUEUE}/${itemId}/${fileId}`),
    asJpeg: (itemId, fileId) => asJpeg(`${QUEUE}/${itemId}/${fileId}`),
    write: (id, json) =>
      folder.write(`${QUEUE}/${id}/${DESCRIPTION}`, new TextEncoder().encode(json)),
    async remove(id) {
      if (!(await folder.list(QUEUE)).some(({ name }) => name === id)) return;
      // Out of the queue in one step: a removal cut short must not leave half an item.
      await folder.move(`${QUEUE}/${id}`, `${QUEUE}/${REMOVED}${id}`);
      await folder.remove(`${QUEUE}/${REMOVED}${id}`);
    },
  };
}
