// The page tree as one flat list of rows, from one live query per open level: closed pages cost
// nothing, and a change re-reads only the level it touched.
import type { ChildEntry } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { LiveQuery, Store } from "@lydie/store";

export type TreeRow = {
  id: string;
  page: ChildEntry;
  depth: number;
  // A collection's rows belong to its views, not to the tree.
  collection: boolean;
  expandable: boolean;
  expanded: boolean;
};

export type TreeState = {
  rows: readonly TreeRow[];
  isLoading: boolean;
  error: Error | undefined;
};

export type PageTree = {
  getSnapshot: () => TreeState;
  subscribe: (listener: () => void) => () => void;
  toggle: (id: string) => void;
  close: () => void;
};

export type PageTreeOptions = {
  expanded?: readonly string[];
  onExpandedChange?: (expanded: string[]) => void;
};

export function createPageTree(
  store: Pick<Store, "live">,
  workspaceId: string,
  options: PageTreeOptions = {},
): PageTree {
  const expanded = new Set(options.expanded);
  const levels = new Map<string | null, LiveQuery<ChildEntry>>();
  const listeners = new Set<() => void>();
  let previous = new Map<string, TreeRow>();
  let state: TreeState = { rows: [], isLoading: true, error: undefined };
  const collections = store.live(queries.databases(workspaceId));

  const level = (parentId: string | null): LiveQuery<ChildEntry> => {
    let live = levels.get(parentId);
    if (!live) {
      live = store.live(queries.children(workspaceId, parentId));
      live.subscribe(update);
      levels.set(parentId, live);
    }
    return live;
  };

  function update() {
    const isCollection = new Set(collections.state.data.map((c) => c.id));
    const rows: TreeRow[] = [];
    const shown = new Set<string | null>();
    let waiting = collections.state.isLoading;
    let error = collections.state.error;
    const walk = (parentId: string | null, depth: number) => {
      shown.add(parentId);
      const { data, isLoading, error: failed } = level(parentId).state;
      waiting ||= isLoading;
      error ??= failed;
      for (const page of data) {
        const collection = isCollection.has(page.id);
        const expandable = !collection && page.childCount > 0;
        const open = expandable && expanded.has(page.id);
        const old = previous.get(page.id);
        const same =
          old?.page === page &&
          old.depth === depth &&
          old.collection === collection &&
          old.expanded === open;
        rows.push(
          same ? old : { id: page.id, page, depth, collection, expandable, expanded: open },
        );
        if (open) walk(page.id, depth + 1);
      }
    };
    walk(null, 0);
    // The first paint waits for every open level, so the list does not grow under the finger.
    if (state.isLoading && waiting && !error) return;
    for (const [parentId, live] of levels) {
      if (shown.has(parentId)) continue;
      levels.delete(parentId);
      void live.close();
    }
    previous = new Map(rows.map((row) => [row.id, row]));
    state = { rows, isLoading: false, error };
    for (const listener of [...listeners]) listener();
  }

  collections.subscribe(update);
  update();

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toggle(id) {
      if (!expanded.delete(id)) expanded.add(id);
      options.onExpandedChange?.([...expanded]);
      update();
    },
    close() {
      listeners.clear();
      void collections.close();
      for (const live of levels.values()) void live.close();
      levels.clear();
    },
  };
}
