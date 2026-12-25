// The page tree as one flat list of rows, from one live query per open level: closed pages cost
// nothing, and a change re-reads only the level it touched. In sections: the favorites, and in a
// hosted workspace where the pages live (each teamspace, Private, Shared with you).
import { spaceName, teamspacesShown } from "@lydie/contract";
import type { ChildEntry, Document, TeamspaceMemberRow, TeamspaceRow } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { LiveQuery, Store, StoreQuery } from "@lydie/store";

import { pageKind } from "./page-kind";
import type { PageKind } from "./page-kind";

export type TreeRow = {
  id: string;
  page: ChildEntry;
  kind: PageKind;
  depth: number;
  // A collection's rows belong to its views, not to the tree.
  collection: boolean;
  expandable: boolean;
  expanded: boolean;
};

export type TreeSection = {
  key: string;
  title: string;
  collapsed: boolean;
  // Where a page made in it goes: a teamspace, or null for the person's private section. Absent
  // where none can be made.
  teamspaceId?: string | null;
};

export type TreeItem =
  | { kind: "section"; key: string; section: TreeSection }
  // A section without pages.
  | { kind: "empty"; key: string }
  | { kind: "page"; key: string; row: TreeRow };

export type TreeState = {
  // The pages of the tree that show, without the favorites (which are in it too).
  rows: readonly TreeRow[];
  // What the list draws.
  items: readonly TreeItem[];
  isLoading: boolean;
  error: Error | undefined;
};

export type PageTree = {
  getSnapshot: () => TreeState;
  subscribe: (listener: () => void) => () => void;
  toggle: (id: string) => void;
  toggleSection: (key: string) => void;
  // Groups a hosted workspace's pages by where they live for this person. Until then, and on the
  // notes on this phone, they are one list.
  signedInAs: (userId: string) => void;
  // A page made here in a teamspace, which the server has not said yet.
  place: (id: string, teamspaceId: string) => void;
  close: () => void;
};

export type PageTreeOptions = {
  expanded?: readonly string[];
  onExpandedChange?: (expanded: string[]) => void;
  collapsed?: readonly string[];
  onCollapsedChange?: (collapsed: string[]) => void;
  placed?: ReadonlyMap<string, string>;
  // Default: shown.
  favorites?: boolean;
};

const FAVORITES = "favorites";
const DOCUMENTS = "documents";
const PRIVATE = "private";
const SHARED = "shared";

type Group = { key: string; title: string; teamspaceId?: string | null; roots: ChildEntry[] };

export function createPageTree(
  store: Pick<Store, "live">,
  workspaceId: string,
  options: PageTreeOptions = {},
): PageTree {
  const expanded = new Set(options.expanded);
  const collapsed = new Set(options.collapsed);
  const placed = new Map(options.placed);
  const levels = new Map<string | null, LiveQuery<ChildEntry>>();
  const listeners = new Set<() => void>();
  const open = new Set<LiveQuery<unknown>>();
  let previous = new Map<string, TreeRow>();
  let state: TreeState = { rows: [], items: [], isLoading: true, error: undefined };
  let closed = false;

  function watch<T>(query: StoreQuery<T>): LiveQuery<T> {
    const live = store.live(query);
    live.subscribe(update);
    open.add(live);
    return live;
  }
  const stop = (live: LiveQuery<unknown>) => {
    open.delete(live);
    void live.close();
  };

  const collections = watch(queries.databases(workspaceId));
  const favorites = options.favorites === false ? null : watch(queries.favorites(workspaceId));
  const favoritePages = new Map<string, LiveQuery<{ document: Document }>>();
  let person: {
    id: string;
    teamspaces: LiveQuery<TeamspaceRow>;
    memberships: LiveQuery<TeamspaceMemberRow>;
  } | null = null;

  const level = (parentId: string | null): LiveQuery<ChildEntry> => {
    let live = levels.get(parentId);
    if (!live) {
      live = watch(queries.children(workspaceId, parentId));
      levels.set(parentId, live);
    }
    return live;
  };

  function groups(roots: readonly ChildEntry[]): Group[] {
    if (!person) return [{ key: DOCUMENTS, title: "Documents", roots: [...roots] }];
    const me = person.id;
    const joined = new Set(person.memberships.state.data.map((m) => m.teamspaceId));
    const teamspaces = person.teamspaces.state.data;
    const shown = teamspacesShown(teamspaces);
    const spaces = new Map<string, Group>();
    for (const t of teamspaces)
      if (joined.has(t.id))
        spaces.set(t.id, {
          key: t.id,
          title: spaceName(t, shown),
          teamspaceId: t.id,
          roots: [],
        });
    const mine: Group = { key: PRIVATE, title: "Private", teamspaceId: null, roots: [] };
    const shared: Group = { key: SHARED, title: "Shared with you", roots: [] };
    for (const page of roots) {
      // A page made a moment ago has no owner yet: it is the person's own.
      const own = !page.privateOwnerId || page.privateOwnerId === me;
      const teamspaceId =
        page.teamspaceId ?? (page.privateOwnerId ? null : (placed.get(page.id) ?? null));
      const group = teamspaceId ? (spaces.get(teamspaceId) ?? shared) : own ? mine : shared;
      group.roots.push(page);
    }
    return [...spaces.values(), mine, ...(shared.roots.length > 0 ? [shared] : [])];
  }

  function favoriteRows(): TreeRow[] {
    const ids = favorites?.state.data.map((favorite) => favorite.documentId) ?? [];
    for (const [id, live] of favoritePages) {
      if (ids.includes(id)) continue;
      favoritePages.delete(id);
      stop(live);
    }
    return ids.flatMap((id) => {
      let live = favoritePages.get(id);
      if (!live) {
        live = watch(queries.getDoc(id, { includeBody: false }));
        favoritePages.set(id, live);
      }
      const page = live.state.data[0]?.document;
      if (!page || page.deletedAt) return [];
      const kind = pageKind(collections.state.data, page);
      return [
        {
          id,
          page: { ...page, childCount: 0 },
          kind,
          depth: 0,
          collection: kind === "collection",
          expandable: false,
          expanded: false,
        },
      ];
    });
  }

  function update() {
    if (closed) return;
    const rows: TreeRow[] = [];
    const items: TreeItem[] = [];
    const shown = new Set<string | null>([null]);
    let waiting = false;
    let error: Error | undefined;
    const read = <T>(live: LiveQuery<T>): readonly T[] => {
      waiting ||= live.state.isLoading;
      error ??= live.state.error;
      return live.state.data;
    };
    const known = read(collections);
    if (favorites) read(favorites);
    if (person) {
      read(person.teamspaces);
      read(person.memberships);
    }
    const walk = (pages: readonly ChildEntry[], depth: number) => {
      for (const page of pages) {
        const kind = pageKind(known, page);
        const collection = kind === "collection";
        const expandable = !collection && page.childCount > 0;
        const isOpen = expandable && expanded.has(page.id);
        const old = previous.get(page.id);
        const row =
          old?.page === page && old.depth === depth && old.kind === kind && old.expanded === isOpen
            ? old
            : { id: page.id, page, kind, depth, collection, expandable, expanded: isOpen };
        rows.push(row);
        items.push({ kind: "page", key: row.id, row });
        if (!isOpen) continue;
        shown.add(page.id);
        walk(read(level(page.id)), depth + 1);
      }
    };
    const head = (key: string, title: string, teamspaceId?: string | null): boolean => {
      const section: TreeSection = { key, title, collapsed: collapsed.has(key) };
      if (teamspaceId !== undefined) section.teamspaceId = teamspaceId;
      items.push({ kind: "section", key: `section:${key}`, section });
      return !section.collapsed;
    };

    const starred = favoriteRows();
    for (const live of favoritePages.values()) read(live);
    if (starred.length > 0 && head(FAVORITES, "Favorites"))
      for (const row of starred) items.push({ kind: "page", key: `favorite:${row.id}`, row });
    // One list alone needs no heading.
    const headed = person !== null || starred.length > 0;
    for (const { key, title, teamspaceId, roots } of groups(read(level(null)))) {
      if (headed && !head(key, title, teamspaceId)) continue;
      if (roots.length === 0 && person) items.push({ kind: "empty", key: `empty:${key}` });
      walk(roots, 0);
    }

    // The first paint waits for every open level, so the list does not grow under the finger.
    if (state.isLoading && waiting && !error) return;
    for (const [parentId, live] of levels) {
      if (shown.has(parentId)) continue;
      levels.delete(parentId);
      stop(live);
    }
    previous = new Map(rows.map((row) => [row.id, row]));
    state = { rows, items, isLoading: false, error };
    for (const listener of [...listeners]) listener();
  }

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
    toggleSection(key) {
      if (!collapsed.delete(key)) collapsed.add(key);
      options.onCollapsedChange?.([...collapsed]);
      update();
    },
    signedInAs(userId) {
      if (closed || person?.id === userId) return;
      if (person) {
        stop(person.teamspaces);
        stop(person.memberships);
      }
      person = {
        id: userId,
        teamspaces: watch(queries.teamspaces(workspaceId)),
        memberships: watch(queries.teamspaceMemberships(workspaceId, userId)),
      };
      // Not in sections until it is known which: a teamspace's page would show as shared first.
      state = { ...state, isLoading: true };
      update();
    },
    place(id, teamspaceId) {
      placed.set(id, teamspaceId);
      update();
    },
    close() {
      closed = true;
      listeners.clear();
      for (const live of [...open]) stop(live);
      levels.clear();
    },
  };
}
