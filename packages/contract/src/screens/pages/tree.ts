// Home as one flat list: the pages to jump back to, the favorites, and the page tree, which in a hosted
// workspace stands in sections (each teamspace, Private, Shared with you). One live query per open
// level and each cut off, so what Home reads and draws does not grow with the workspace.
import type { TeamspaceMemberRow, TeamspaceRow } from "../../access.ts";
import type { ChildEntry, Document } from "../../entities.ts";
import { jumpList, recordOpen } from "../../recents.ts";
import type { Opened } from "../../recents.ts";
import { spaceName, teamspacesShown } from "../../spaces.ts";
import type { PageKind } from "../schema.ts";
import { indexCollections, kindIn } from "./kind.ts";
import type { OpenQuery, PageQueries, PageQuery, PageReads, PageSpace } from "./reads.ts";

export type TreeRow = {
  id: string;
  page: Document;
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
  // The teamspace every member is in.
  isDefault?: boolean;
};

export type TreeItem =
  // "Jump back in": beside each other, not below.
  | { kind: "jump"; key: string; rows: readonly TreeRow[] }
  | { kind: "section"; key: string; section: TreeSection }
  // A section without pages, or whose pages could not be read.
  | { kind: "empty"; key: string; failed: boolean }
  | { kind: "page"; key: string; row: TreeRow }
  // The level goes on; `showMore(level)`.
  | { kind: "more"; key: string; level: string; depth: number };

export type Destination = {
  teamspaceId: string | null;
  // The page it goes beside; without one, last.
  beforeId?: string | undefined;
  afterId?: string | undefined;
};

// Where a page is, as `paths` says it of the page and of the topmost one above it.
export type PagePlace = {
  topId: string;
  teamspaceId: string | null;
  privateOwnerId: string | null;
};

export type TreeState = {
  // The pages of the tree that show, without the favorites and the ones to jump back to.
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
  showMore: (level: string) => void;
  // A page was opened on this phone.
  visited: (id: string) => void;
  opened: () => readonly Opened[];
  // The name of the section a page stands in; null where there are none.
  sectionOf: (page: PagePlace) => string | null;
  // Groups a hosted workspace's pages by where they live for this person. Until then, and on the
  // notes on this phone, they are one list.
  signedInAs: (userId: string) => void;
  // A page made here in a teamspace, which the server has not said yet.
  place: (id: string, teamspaceId: string) => void;
  // A page the server is moving to the top of another section: shown there already. Returns what takes
  // that back, for when it is refused.
  send: (page: Document, to: Destination) => () => void;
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
  // Left out, the tree neither shows nor keeps what was opened.
  opened?: readonly Opened[];
  onOpenedChange?: (opened: readonly Opened[]) => void;
  // Pages that may be opened next: those to jump back to, and the first of a page just expanded.
  onLikely?: (ids: string[]) => void;
};

// Of a level or section, at first and with each "Show more".
export const LEVEL_FIRST = 30;
const LEVEL_MORE = 100;
const JUMP_LIMIT = 8;
// Of a page just expanded, about what comes on screen.
const LIKELY = 10;
// Fewer say nothing the tree under them does not.
const JUMP_LEAST = 3;

// Sync brings a move to another section. Longer than this, it did not.
const ARRIVES_MS = 15_000;

const JUMP = "jump";
const FAVORITES = "favorites";
const DOCUMENTS = "documents";
const PRIVATE = "private";
const SHARED = "shared";

const rootLevel = (section: string) => `section:${section}`;

type Group = {
  key: string;
  title: string;
  teamspaceId?: string | null;
  isDefault?: boolean;
  space?: PageSpace;
};

// A live query whose question changes: the last answer stands until the next one is there.
type Slot = {
  asked: string;
  live: OpenQuery<unknown>;
  before: OpenQuery<unknown> | null;
  // The answer that shows, and its place among all answers: a later one knows more.
  data: readonly unknown[] | null;
  at: number;
};

const joinedTeamspaces = (
  teamspaces: readonly TeamspaceRow[],
  memberships: readonly TeamspaceMemberRow[],
) => {
  const joined = new Set(memberships.map((m) => m.teamspaceId));
  return teamspaces.filter((t) => joined.has(t.id));
};

// The section a page stands in for `me`. `sent`: the teamspace it was put in here, where the server has not
// said so yet.
export function sectionName(
  { teamspaceId, privateOwnerId }: Omit<PagePlace, "topId">,
  me: string,
  teamspaces: readonly TeamspaceRow[],
  memberships: readonly TeamspaceMemberRow[],
  sent: string | null = null,
): string {
  const space = teamspaceId ?? (privateOwnerId ? null : sent);
  if (!space) return !privateOwnerId || privateOwnerId === me ? "Private" : "Shared with you";
  const found = joinedTeamspaces(teamspaces, memberships).find((t) => t.id === space);
  return found ? spaceName(found, teamspacesShown(teamspaces)) : "Shared with you";
}

export function createPageTree(
  reads: Pick<PageReads, "live">,
  options: PageTreeOptions = {},
): PageTree {
  const expanded = new Set(options.expanded);
  const collapsed = new Set(options.collapsed);
  const placed = new Map(options.placed);
  const limits = new Map<string, number>();
  const slots = new Map<string, Slot>();
  const listeners = new Set<() => void>();
  let opened = options.opened ?? [];
  let me: string | null = null;
  let previous = new Map<string, TreeRow>();
  let state: TreeState = { rows: [], items: [], isLoading: true, error: undefined };
  let closed = false;
  // Expanded by hand, their pages not read yet.
  const unfolded = new Set<string>();
  const arriving = new Map<string, Destination & { page: Document }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let jumped = "";
  let answers = 0;

  // Only pages with a text of their own to fetch.
  const likely = (rows: readonly TreeRow[]) => {
    const ids = rows.filter((r) => r.kind === "page" || r.kind === "row").map((r) => r.id);
    if (ids.length > 0) options.onLikely?.(ids);
  };

  // Closing is not enough: a query that others read too stays open, and would go on telling this tree.
  const following = new Map<OpenQuery<unknown>, () => void>();
  const letGo = (query: OpenQuery<unknown>) => {
    following.get(query)?.();
    following.delete(query);
    void query.close();
  };

  const limitOf = (level: string) => limits.get(level) ?? LEVEL_FIRST;

  function teamspaceGroups(
    teamspaces: readonly TeamspaceRow[],
    memberships: readonly TeamspaceMemberRow[],
  ): Group[] {
    const shown = teamspacesShown(teamspaces);
    return joinedTeamspaces(teamspaces, memberships).map((t) => ({
      key: t.id,
      title: spaceName(t, shown),
      teamspaceId: t.id,
      isDefault: t.isDefault,
      space: { teamspaceId: t.id },
    }));
  }

  function update() {
    if (closed) return;
    const rows: TreeRow[] = [];
    const items: TreeItem[] = [];
    const asked = new Set<string>();
    const drawn = new Map<string, TreeRow>();
    let waiting = false;
    let error: Error | undefined;

    const ask = <K extends PageQuery>(
      key: string,
      name: K,
      of: PageQueries[K]["ask"],
    ): readonly PageQueries[K]["row"][] => {
      type T = PageQueries[K]["row"];
      asked.add(key);
      const question = `${name}${JSON.stringify(of)}`;
      let slot = slots.get(key);
      if (slot?.asked !== question) {
        const loaded = slot && !slot.live.state.isLoading ? slot.live : slot?.before;
        if (slot && slot.live !== loaded) letGo(slot.live);
        if (slot?.before && slot.before !== loaded) letGo(slot.before);
        slot = {
          asked: question,
          live: reads.live(name, of),
          before: loaded ?? null,
          data: slot?.data ?? null,
          at: slot?.at ?? 0,
        };
        slots.set(key, slot);
        following.set(slot.live, slot.live.subscribe(update));
      }
      error ??= slot.live.state.error;
      const isWaiting = slot.live.state.isLoading && !slot.live.state.error;
      if (isWaiting && !slot.before) waiting = true;
      else if (!isWaiting && slot.before) {
        letGo(slot.before);
        slot.before = null;
      }
      const { data } = (slot.before ?? slot.live).state;
      if (slot.data !== data) {
        slot.data = data;
        slot.at = ++answers;
      }
      return data as readonly T[];
    };

    const collections = indexCollections(ask("collections", "collections", {}));

    // The same page keeps its row while nothing about it changed, so its component does not draw.
    const rowOf = (
      key: string,
      page: ChildEntry | Document,
      depth: number,
      tree: { expandable: boolean; expanded: boolean } = { expandable: false, expanded: false },
    ): TreeRow => {
      const kind = kindIn(collections, page);
      const old = previous.get(key);
      const row =
        old?.page === page &&
        old.depth === depth &&
        old.kind === kind &&
        old.expandable === tree.expandable &&
        old.expanded === tree.expanded
          ? old
          : {
              id: page.id,
              page,
              kind,
              depth,
              collection: kind === "collection",
              ...tree,
            };
      drawn.set(key, row);
      return row;
    };

    const head = ({ key, title, teamspaceId, isDefault }: Group): boolean => {
      const section: TreeSection = { key, title, collapsed: collapsed.has(key) };
      if (teamspaceId !== undefined) section.teamspaceId = teamspaceId;
      if (isDefault) section.isDefault = true;
      items.push({ kind: "section", key: `section:${key}`, section });
      return !section.collapsed;
    };

    // One more than is shown says whether there are more. Without the pages on their way elsewhere.
    const askLevel = (level: string, parentId: string | null, space?: PageSpace) => {
      const pages = ask(level, "children", {
        parentId,
        limit: limitOf(level) + 1,
        ...(space ? { space } : {}),
      });
      return arriving.size === 0 ? pages : pages.filter((page) => !isElsewhere(page));
    };
    const isElsewhere = (page: ChildEntry): boolean => {
      const to = arriving.get(page.id);
      if (!to) return false;
      const there =
        page.parentId === null &&
        (page.teamspaceId ?? null) === to.teamspaceId &&
        (to.teamspaceId !== null || page.privateOwnerId === me);
      if (there) arriving.delete(page.id);
      return !there;
    };
    const withArriving = (teamspaceId: string | null | undefined, pages: readonly ChildEntry[]) => {
      const shown = [...pages];
      for (const { page, teamspaceId: to, beforeId, afterId } of arriving.values()) {
        if (to !== teamspaceId || shown.some((each) => each.id === page.id)) continue;
        const at = shown.findIndex((each) => each.id === (beforeId ?? afterId));
        shown.splice(at < 0 ? shown.length : beforeId ? at : at + 1, 0, { ...page, childCount: 0 });
      }
      return shown;
    };

    const canExpand = (page: ChildEntry) => !collections.has(page.id) && page.childCount > 0;

    // The levels answer one after the other, so a page that moved can still be in the one it left. It is
    // drawn once: in the level that answered last, which has looked since the move.
    const levelOf = new Map<string, string>();
    const looked = new Set<string>();
    const answeredAt = (level: string) => slots.get(level)?.at ?? 0;
    const place = (level: string, pages: readonly ChildEntry[], above: readonly string[]) => {
      looked.add(level);
      for (const page of pages.slice(0, limitOf(level))) {
        // It moved out of a page that went into it: what stands over it is the older answer's.
        if (above.includes(page.id)) continue;
        const other = levelOf.get(page.id);
        if (other === undefined || answeredAt(level) > answeredAt(other))
          levelOf.set(page.id, level);
        if (canExpand(page) && expanded.has(page.id) && !looked.has(page.id))
          place(page.id, askLevel(page.id, page.id), [...above, page.id]);
      }
    };

    const walk = (level: string, pages: readonly ChildEntry[], depth: number) => {
      const limit = limitOf(level);
      for (const page of pages.slice(0, limit)) {
        if (levelOf.get(page.id) !== level) continue;
        const expandable = canExpand(page);
        const row = rowOf(page.id, page, depth, {
          expandable,
          expanded: expandable && expanded.has(page.id),
        });
        rows.push(row);
        items.push({ kind: "page", key: row.id, row });
        if (!row.expanded) continue;
        const inside = askLevel(page.id, page.id);
        const first = rows.length;
        walk(page.id, inside, depth + 1);
        if (inside.length > 0 && unfolded.delete(page.id))
          likely(
            rows
              .slice(first)
              .filter((r) => r.depth === depth + 1)
              .slice(0, LIKELY),
          );
      }
      if (pages.length > limit) items.push({ kind: "more", key: `more:${level}`, level, depth });
    };

    let headed = me !== null;
    if (options.opened) {
      const known = ask(JUMP, "pages", {
        // A few to spare: some may be in the trash.
        ids: opened.slice(0, 2 * JUMP_LIMIT).map((o) => o.id),
      });
      const pages = new Map<string, Document>(
        known.filter((d) => !d.deletedAt).map((d) => [d.id, d]),
      );
      const here = opened.filter((o) => pages.has(o.id));
      if (here.length < JUMP_LIMIT)
        for (const page of ask("changed", "recent", { limit: 2 * JUMP_LIMIT }))
          if (!pages.has(page.id)) pages.set(page.id, page);
      const ids = jumpList(here, [...pages.values()], JUMP_LIMIT);
      if (ids.length >= JUMP_LEAST) {
        headed = true;
        if (head({ key: JUMP, title: "Jump back in" })) {
          const cards = ids.map((id) => rowOf(`jump:${id}`, pages.get(id)!, 0));
          items.push({ kind: "jump", key: JUMP, rows: cards });
          const now = [...ids].sort().join();
          if (!waiting && now !== jumped) {
            jumped = now;
            likely(cards);
          }
        }
      }
    }

    if (options.favorites !== false) {
      // Two devices can each have made it one.
      const ids = [...new Set(ask("favorites", "favorites", {}).map((f) => f.documentId))];
      const found = new Map(
        ids.length > 0 ? ask("favorite pages", "pages", { ids }).map((d) => [d.id, d]) : [],
      );
      const pages = ids.flatMap((id) => {
        const page = found.get(id);
        return page && !page.deletedAt ? [page] : [];
      });
      if (pages.length > 0) {
        headed = true;
        if (head({ key: FAVORITES, title: "Favorites" })) {
          const limit = limitOf(FAVORITES);
          for (const page of pages.slice(0, limit))
            items.push({
              kind: "page",
              key: `favorite:${page.id}`,
              row: rowOf(`favorite:${page.id}`, page, 0),
            });
          if (pages.length > limit)
            items.push({ kind: "more", key: `more:${FAVORITES}`, level: FAVORITES, depth: 0 });
        }
      }
    }

    if (me === null) {
      const level = rootLevel(DOCUMENTS);
      const pages = askLevel(level, null);
      // One list alone needs no heading.
      if (!headed || head({ key: DOCUMENTS, title: "Documents" })) {
        place(level, pages, []);
        walk(level, pages, 0);
      }
    } else {
      const unsent = askLevel(rootLevel(PRIVATE), null, { privateOf: me });
      const shared = askLevel(rootLevel(SHARED), null, { sharedWith: me });
      const placeOf = (page: ChildEntry) => (page.privateOwnerId ? undefined : placed.get(page.id));
      const groups: Group[] = [
        ...teamspaceGroups(
          ask("teamspaces", "teamspaces", {}),
          ask("memberships", "memberships", { of: me }),
        ),
        { key: PRIVATE, title: "Private", teamspaceId: null },
        ...(shared.length > 0 ? [{ key: SHARED, title: "Shared with you" }] : []),
      ];
      const pagesOf = (group: Group): readonly ChildEntry[] => {
        if (group.key === SHARED) return shared;
        if (!group.space) return unsent.filter((page) => placeOf(page) === undefined);
        const own = askLevel(rootLevel(group.key), null, group.space);
        const here = new Set(own.map((page) => page.id));
        // Made here a moment ago, and new pages go first.
        const made = unsent.filter((page) => placeOf(page) === group.key && !here.has(page.id));
        return [...made, ...own];
      };
      const tops = new Map<Group, readonly ChildEntry[]>();
      for (const group of groups) {
        if (collapsed.has(group.key)) continue;
        const found = pagesOf(group);
        const pages = arriving.size > 0 ? withArriving(group.teamspaceId, found) : found;
        tops.set(group, pages);
      }
      for (const [group, pages] of tops) place(rootLevel(group.key), pages, []);
      for (const group of groups) {
        const level = rootLevel(group.key);
        head(group);
        const pages = tops.get(group);
        if (!pages) continue;
        if (pages.length === 0)
          items.push({
            kind: "empty",
            key: `empty:${group.key}`,
            failed: slots.get(level)?.live.state.error !== undefined,
          });
        walk(level, pages, 0);
      }
    }

    // The first paint waits for every open level, so the list does not grow under the finger.
    if (state.isLoading && waiting && !error) return;
    for (const [key, slot] of slots) {
      if (asked.has(key)) continue;
      slots.delete(key);
      letGo(slot.live);
      if (slot.before) letGo(slot.before);
    }
    previous = drawn;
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
      if (expanded.delete(id)) unfolded.delete(id);
      else {
        expanded.add(id);
        unfolded.add(id);
      }
      options.onExpandedChange?.([...expanded]);
      update();
    },
    toggleSection(key) {
      if (!collapsed.delete(key)) collapsed.add(key);
      options.onCollapsedChange?.([...collapsed]);
      update();
    },
    showMore(level) {
      limits.set(level, limitOf(level) + LEVEL_MORE);
      update();
    },
    visited(id) {
      // Also when a sheet over the page closes.
      if (!options.opened || closed || opened[0]?.id === id) return;
      opened = recordOpen(opened, id, Date.now());
      options.onOpenedChange?.(opened);
      update();
    },
    opened: () => opened,
    sectionOf({ topId, teamspaceId, privateOwnerId }) {
      if (me === null) return null;
      const data = <T>(key: string) => (slots.get(key)?.live.state.data ?? []) as readonly T[];
      const place = { teamspaceId, privateOwnerId };
      const sent = placed.get(topId) ?? null;
      return sectionName(place, me, data("teamspaces"), data("memberships"), sent);
    },
    signedInAs(userId) {
      if (closed || me === userId) return;
      me = userId;
      // Not in sections until it is known which: a teamspace's page would show as shared first.
      state = { ...state, isLoading: true };
      update();
    },
    place(id, teamspaceId) {
      placed.set(id, teamspaceId);
      update();
    },
    send(page, to) {
      const sent = { ...to, page };
      arriving.set(page.id, sent);
      update();
      const back = () => {
        clearTimeout(timer);
        timers.delete(timer);
        // Moved again meanwhile: that has its own.
        if (arriving.get(page.id) !== sent) return;
        arriving.delete(page.id);
        update();
      };
      const timer = setTimeout(back, ARRIVES_MS);
      timers.add(timer);
      return back;
    },
    close() {
      closed = true;
      listeners.clear();
      for (const timer of timers) clearTimeout(timer);
      for (const { live, before } of slots.values()) {
        letGo(live);
        if (before) letGo(before);
      }
      slots.clear();
    },
  };
}
