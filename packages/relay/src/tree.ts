import * as Y from "yjs";

import type { SyncClient } from "./client.ts";
import { pageFile } from "./page.ts";
import type { PageFile, Pages } from "./page.ts";
import { paths } from "./placement.ts";
import type { Place, Placement } from "./placement.ts";

// The doc that holds where every page sits. Members have it; a guest does not, and sees the
// pages shared with them at the top level.
export const TREE = "workspace";

// Each field is its own key in the page's map, so concurrent changes to different fields both
// land; the same field is last-writer-wins.
const places = (tree: Y.Doc): Y.Map<Y.Map<unknown>> => tree.getMap("pages");

export function place(tree: Y.Doc, id: string, fields: Partial<Place>, origin?: unknown): void {
  tree.transact(() => {
    let map = places(tree).get(id);
    if (!map) {
      map = new Y.Map();
      places(tree).set(id, map);
    }
    for (const [key, value] of Object.entries(fields)) {
      if (map.get(key) !== value) map.set(key, value);
    }
  }, origin);
}

export function placesOf(tree: Y.Doc): Map<string, Place> {
  const out = new Map<string, Place>();
  for (const [id, map] of places(tree)) {
    const parent = map.get("parent");
    const order = map.get("order");
    out.set(id, {
      parent: typeof parent === "string" ? parent : null,
      order: typeof order === "string" ? order : "",
      trashed: map.get("trashed") === true,
    });
  }
  return out;
}

// The tree document as a device's `Placement`.
export function treePlacement(client: SyncClient): Placement {
  return {
    all: () => (client.has(TREE) ? placesOf(client.doc(TREE)) : new Map()),
    set: (id, change) => place(client.doc(TREE), id, change),
    // A device that has heard of a workspace and has no tree may not read it, and makes none.
    ready: () => !client.awaits(TREE) && (client.has(TREE) || client.seen === 0),
    mayPlace: () => client.mayWrite(TREE),
    subscribe: (listener) =>
      client.subscribe((event) => {
        const isTree =
          event.type === "remote" || event.type === "local" || event.type === "reload"
            ? new Set(event.docs).has(TREE)
            : event.type === "level" && event.pages.has(TREE);
        if (isTree) listener();
      }),
  };
}

type Device = Pages & { ids(): string[]; has(id: string): boolean };

// The folder a device would hold: every live page's file text at its path. A page the device
// has but the tree does not place (all of them, for a guest) sits at the top level.
export function folderOf(device: Device): Map<string, string> {
  const entries = device.has(TREE) ? placesOf(device.doc(TREE)) : new Map<string, Place>();
  const files = new Map<string, PageFile>();
  for (const id of device.ids()) {
    if (id === TREE) continue;
    const file = pageFile(device, id);
    files.set(id, file);
    if (!entries.has(id)) entries.set(id, { parent: null, order: "", trashed: false });
  }
  for (const id of [...entries.keys()]) if (!files.has(id)) entries.delete(id);
  const titles = new Map([...files].map(([id, f]) => [id, f.title]));
  const out = new Map<string, string>();
  for (const [id, path] of paths(entries, titles)) {
    const file = files.get(id)!;
    if (!file.folder) out.set(path, file.text);
  }
  return out;
}
