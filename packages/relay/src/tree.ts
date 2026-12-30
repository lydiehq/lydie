import { fileNameFor, uniqueName } from "@lydie/contract";
import * as Y from "yjs";

import { pageFile } from "./page.ts";
import type { Pages } from "./page.ts";

// The doc that holds where every page sits. Members have it; a guest does not, and sees the
// pages shared with them at the top level.
export const TREE = "workspace";

// Each field is its own key in the page's map, so concurrent changes to different fields both
// land; the same field is last-writer-wins. The title is not here: it travels with the page.
export type Place = { parent: string | null; order: string; trashed: boolean };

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

// Where every page goes, from the merged tree and the titles alone, so every device computes the
// same folder:
// - a parent that does not exist means the top level;
// - concurrent moves that form a cycle are broken at the cycle's smallest id, which goes to the
//   top level;
// - a live page under a trashed one goes under its nearest live ancestor;
// - siblings whose names collide (case-insensitively) keep them in id order: the smallest id
//   keeps the name, the others get "Name 1", "Name 2", as the file bridge names them.
export function paths(entries: ReadonlyMap<string, Place>, titles: ReadonlyMap<string, string>) {
  const parent = new Map<string, string | null>();
  for (const [id, e] of entries) {
    parent.set(id, e.parent !== null && entries.has(e.parent) && e.parent !== id ? e.parent : null);
  }
  for (;;) {
    let broke = false;
    const done = new Set<string>();
    for (const start of [...parent.keys()].sort()) {
      if (done.has(start)) continue;
      const path: string[] = [];
      const onPath = new Set<string>();
      let at: string | null = start;
      while (at !== null && !done.has(at) && !onPath.has(at)) {
        path.push(at);
        onPath.add(at);
        at = parent.get(at) ?? null;
      }
      if (at !== null && onPath.has(at)) {
        parent.set(path.slice(path.indexOf(at)).sort()[0]!, null);
        broke = true;
        break;
      }
      for (const id of path) done.add(id);
    }
    if (!broke) break;
  }

  const live = [...entries].filter(([, e]) => !e.trashed).map(([id]) => id);
  const effective = new Map<string, string | null>();
  for (const id of live) {
    let p = parent.get(id) ?? null;
    while (p !== null && entries.get(p)!.trashed) p = parent.get(p) ?? null;
    effective.set(id, p);
  }
  const groups = new Map<string | null, string[]>();
  for (const id of live) {
    const p = effective.get(id)!;
    const group = groups.get(p);
    if (group) group.push(id);
    else groups.set(p, [id]);
  }
  const names = new Map<string, string>();
  for (const ids of groups.values()) {
    const taken = new Set<string>();
    const seen = new Set<string>();
    const losers: string[] = [];
    for (const id of [...ids].sort()) {
      const name = fileNameFor(titles.get(id) ?? "");
      if (seen.has(name.toLowerCase())) {
        losers.push(id);
        continue;
      }
      seen.add(name.toLowerCase());
      names.set(id, name);
      taken.add(name);
    }
    for (const id of losers) {
      const name = uniqueName(fileNameFor(titles.get(id) ?? ""), taken);
      names.set(id, name);
      taken.add(name);
    }
  }
  const out = new Map<string, string>();
  const pathOf = (id: string): string => {
    const p = effective.get(id) ?? null;
    return p === null ? names.get(id)! : `${pathOf(p)}/${names.get(id)!}`;
  };
  for (const id of live) out.set(id, `${pathOf(id)}.md`);
  return out;
}

type Device = Pages & { ids(): string[]; has(id: string): boolean };

// The folder a device would hold: every live page's file text at its path. A page the device
// has but the tree does not place (all of them, for a guest) sits at the top level.
export function folderOf(device: Device): Map<string, string> {
  const entries = device.has(TREE) ? placesOf(device.doc(TREE)) : new Map<string, Place>();
  const files = new Map<string, { title: string; text: string }>();
  for (const id of device.ids()) {
    if (id === TREE) continue;
    files.set(id, pageFile(device, id));
    if (!entries.has(id)) entries.set(id, { parent: null, order: "", trashed: false });
  }
  for (const id of [...entries.keys()]) if (!files.has(id)) entries.delete(id);
  const titles = new Map([...files].map(([id, f]) => [id, f.title]));
  const out = new Map<string, string>();
  for (const [id, path] of paths(entries, titles)) out.set(path, files.get(id)!.text);
  return out;
}
