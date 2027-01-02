import type { FolderPeerOptions, Page } from "../src/index.ts";
import { edit, folderOf, newPlace, newTold, run } from "./device.ts";
import type { Place, Running } from "./device.ts";
import { MemoryPages, newStorage } from "./memory-cloud.ts";
import type { MemoryCloud } from "./memory-cloud.ts";

const ids = new Map<string, string>();
export const idOf = (title: string) => {
  if (!ids.has(title)) ids.set(title, crypto.randomUUID());
  return ids.get(title)!;
};

export function page(title: string, body: string, more: Partial<Page> = {}): [string, Page] {
  const at = { parent: null, order: `a${title}`, trashed: false };
  return [idOf(title), { title, body, properties: {}, database: null, ...at, ...more }];
}

export async function join(
  cloud: MemoryCloud,
  name: string,
  options: Partial<FolderPeerOptions> = {},
  before?: (place: Place, pages: MemoryPages) => Promise<void>,
) {
  const place = newPlace(name);
  const storage = newStorage();
  const told = newTold();
  let pages = new MemoryPages(cloud, name, storage);
  let running: Running;
  const start = async () => {
    pages = new MemoryPages(cloud, name, storage);
    pages.connect();
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    running = await run(place, pages, told, options);
  };
  if (before) {
    pages.connect();
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    await before(place, pages);
    pages.kill();
  }
  await start();
  const device = {
    name,
    files: place.files,
    told,
    get pages() {
      return pages;
    },
    get peer() {
      return running.peer;
    },
    get vault() {
      return running.vault;
    },
    start,
    async stop({ killed = false } = {}) {
      if (killed) {
        pages.kill();
        void running.peer.stop().catch(() => {});
      } else {
        await running.peer.stop();
        pages.kill();
      }
      await running.vault.close();
    },
    edit: (path: string, change: (text: string) => string) => edit(place.files, path, change),
    folder: () => folderOf(place.files),
  };
  return device;
}

export type Device = Awaited<ReturnType<typeof join>>;

// Until nothing has anything left to do, several looks in a row.
export async function settle(...devices: Device[]): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (let calm = 0; calm < 4;) {
    if (Date.now() > deadline) throw new Error("did not settle");
    for (const d of devices) {
      await d.vault.bridge.rescan();
      await d.vault.bridge.idle();
      await d.peer.settle();
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    calm = devices.every((d) => d.peer.settled && d.pages.idle) ? calm + 1 : 0;
  }
}
