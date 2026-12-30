import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { createDirectoryBlob, openNodeStore } from "@lydie/store/node";

import { createQueueFiles } from "../src/capture-files.ts";
import type { SharedFolder } from "../src/capture-files.ts";
import { createCaptureQueue } from "../src/capture-queue.ts";
import type { CaptureReport } from "../src/capture-queue.ts";
import { saveLocal } from "../src/capture-save.ts";
import { createLocalImages } from "../src/local-images.ts";
import { openLocalWorkspace } from "../src/local-workspace.ts";

// A folder of this computer as the one an app shares with its extensions.
export function sharedFolder(root: string): SharedFolder {
  const at = (path: string) => join(root, path);
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  };
  return {
    async list(path) {
      const found = await readdir(at(path), { withFileTypes: true }).catch(missing);
      return (found ?? []).map((entry) => ({ name: entry.name, isFolder: entry.isDirectory() }));
    },
    read: async (path) => {
      const bytes = await readFile(at(path)).catch(missing);
      return bytes && new Uint8Array(bytes);
    },
    async write(path, data) {
      await mkdir(dirname(at(path)), { recursive: true });
      await writeFile(`${at(path)}.part`, data);
      await rename(`${at(path)}.part`, at(path));
    },
    move: (from, to) => rename(at(from), at(to)),
    remove: (path) => rm(at(path), { recursive: true, force: true }),
  };
}

// The notes on a phone and the share extension's queue, all of it in `dir`.
export async function openPhoneWithQueue(dir: string) {
  await mkdir(join(dir, "capture/queue"), { recursive: true });
  const store = await openNodeStore({ path: join(dir, "lydie-local.sqlite") });
  const directory = createDirectoryBlob(join(dir, "attachments"));
  const blob = {
    ...directory,
    has: (key: string) => directory.has!(key),
    urlOf: (key: string) => key,
  };
  const workspace = await openLocalWorkspace(store, blob);
  const images = createLocalImages(workspace, blob);
  const folder = sharedFolder(join(dir, "capture"));
  const files = createQueueFiles(folder, {
    asJpeg: async (path) => (await folder.read(path))!,
  });
  const reports: CaptureReport[] = [];
  const queue = createCaptureQueue({
    files,
    save: (item) => saveLocal(item, files, { ...workspace, images, blob }),
    onReport: (report) => reports.push(report),
  });
  return { ...workspace, images, blob, folder, files, queue, reports };
}
