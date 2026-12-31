import { fileNameFor, uniqueName } from "@lydie/contract";

// Where a page sits. The title is not here: it travels with the page.
export type Place = { parent: string | null; order: string; trashed: boolean };

// Where the workspace keeps its pages' places. What `all` returns may differ from what was `set`
// (another device won, or the change was refused): a reader follows `all`.
export type Placement = {
  // Every page that has a place, by id.
  all(): ReadonlyMap<string, Place>;
  // Changes the given fields of one page's place; a page without a place gets one.
  set(id: string, change: Partial<Place>): void;
  // Tells of changes that did not come from this `Placement`'s own `set`.
  subscribe(listener: () => void): () => void;
  // Whether `all` is what the workspace has: false while it is being fetched. Left out: always.
  ready?(): boolean;
  // Whether this device may change a page's place, or give it one. Left out: every page's.
  mayPlace?(id: string): boolean;
};

export type Projected = {
  // The nearest live ancestor; null is the top level.
  parent: string | null;
  // The file's name, without `.md`.
  name: string;
};

// Where every live page goes, from the places and the titles alone, so every device computes the
// same folder:
// - a parent that does not exist means the top level;
// - concurrent moves that form a cycle are broken at the cycle's smallest id, which goes to the
//   top level;
// - a live page under a trashed one goes under its nearest live ancestor;
// - siblings whose names collide (case-insensitively) keep them in id order: the smallest id
//   keeps the name, the others get "Name 1", "Name 2", as the file bridge names them.
export function project(
  entries: ReadonlyMap<string, Place>,
  titles: ReadonlyMap<string, string>,
): Map<string, Projected> {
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
  return new Map(live.map((id) => [id, { parent: effective.get(id)!, name: names.get(id)! }]));
}

// The path of every live page's file.
export function paths(
  entries: ReadonlyMap<string, Place>,
  titles: ReadonlyMap<string, string>,
): Map<string, string> {
  const placed = project(entries, titles);
  const pathOf = (id: string): string => {
    const { parent, name } = placed.get(id)!;
    return parent === null ? name : `${pathOf(parent)}/${name}`;
  };
  return new Map([...placed.keys()].map((id) => [id, `${pathOf(id)}.md`]));
}
