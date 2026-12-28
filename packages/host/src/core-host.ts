// The workspace the screens are on, and moving to another: the notes on this phone or a hosted
// workspace, never two at once. Free of React Native.
import type { Opened, Operations } from "@lydie/contract";
import type { Runtime } from "@lydie/runtime";
import type { LiveCache, Store } from "@lydie/store";
import { createLiveCache } from "@lydie/store";
import type { WindowScope } from "@lydie/sync";

import type { HostedWorkspace } from "./hosted-workspace.ts";
import type { LocalImages } from "./local-images.ts";
import { createPageTree } from "./page-tree.ts";
import type { PageTree } from "./page-tree.ts";

export type Core = {
  store: Store;
  runtime: Runtime<Operations>;
  workspaceId: string;
  live: LiveCache;
  tree: PageTree;
  // Null for the notes on this phone.
  hosted: HostedWorkspace | null;
  // The images in the notes on this phone; null in a hosted workspace, which has `resolveImage`.
  images: LocalImages | null;
  close(): Promise<void>;
};

const EXPANDED_LAYOUT = "mobile-tree";
const SECTIONS_LAYOUT = "mobile-sections";
const OPENED_LAYOUT = "mobile-opened";

const strings = (saved: unknown): string[] =>
  Array.isArray(saved) ? saved.filter((value) => typeof value === "string") : [];

const openedPages = (saved: unknown): Opened[] =>
  Array.isArray(saved)
    ? saved.filter(
        (o: Partial<Opened> | null) => typeof o?.id === "string" && typeof o.at === "number",
      )
    : [];

// The teamspaces of pages made here that the server does not have yet: only what will be sent says
// where they go.
async function unsentPlaces(store: Store): Promise<Map<string, string>> {
  const places = new Map<string, string>();
  for (const { operation, input } of await store.oplog.list()) {
    if (operation !== "doc.create") continue;
    const { id, teamspaceId } = input as { id?: string; teamspaceId?: string | null };
    if (id && teamspaceId) places.set(id, teamspaceId);
  }
  return places;
}

// `open` with what it was given closed again when it fails: a database that stays open keeps the next
// attempt, and the removal of an account's copy, from having it.
export async function orClose<T>(
  resource: { close(): Promise<void> },
  open: () => Promise<T>,
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    await resource.close().catch(() => {});
    throw error;
  }
}

// Resolves when every write asked for until now is stored: a database writes one at a time, in order.
export async function written(store: Pick<Store, "db">): Promise<void> {
  // An operation asks for its turn a few microtasks after it is called.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await store.db.writeLock(async () => {});
}

// Owns the workspace from here: closes it when it cannot be put together.
export function assembleCore(
  workspace: Pick<Core, "store" | "runtime" | "workspaceId">,
  hosted: HostedWorkspace | null,
  images: LocalImages | null = null,
): Promise<Core> {
  return orClose(hosted ?? workspace.store, () => assemble(workspace, hosted, images));
}

async function assemble(
  workspace: Pick<Core, "store" | "runtime" | "workspaceId">,
  hosted: HostedWorkspace | null,
  images: LocalImages | null,
): Promise<Core> {
  const { store, runtime, workspaceId } = workspace;
  // One hosted database has every workspace of the account.
  const layout = hosted ? `${EXPANDED_LAYOUT}:${workspaceId}` : EXPANDED_LAYOUT;
  const sections = `${SECTIONS_LAYOUT}:${workspaceId}`;
  const openedLayout = `${OPENED_LAYOUT}:${workspaceId}`;
  const [expanded, collapsed, opened, placed] = await Promise.all([
    store.layouts.load(layout),
    store.layouts.load(sections),
    store.layouts.load(openedLayout),
    hosted ? unsentPlaces(store) : undefined,
  ]);
  const tree = createPageTree(store, workspaceId, {
    expanded: strings(expanded),
    onExpandedChange: (ids) => void store.layouts.save(layout, ids).catch(() => {}),
    collapsed: strings(collapsed),
    onCollapsedChange: (keys) => void store.layouts.save(sections, keys).catch(() => {}),
    placed,
    opened: openedPages(opened),
    onLikely: (ids) => hosted?.prefetch(ids),
    onOpenedChange: (pages) => void store.layouts.save(openedLayout, pages).catch(() => {}),
  });
  const live = createLiveCache(store);
  return {
    store,
    runtime,
    workspaceId,
    live,
    tree,
    hosted,
    images,
    async close() {
      live.close();
      tree.close();
      await (hosted ?? store).close();
    },
  };
}

export type CoreState =
  | { kind: "opening" }
  | { kind: "open"; core: Core }
  | { kind: "failed"; hosted: boolean; error: unknown };

export type CoreHost = {
  getSnapshot: () => CoreState;
  subscribe: (listener: () => void) => () => void;
  // Leaves the workspace that is open and opens another; the last one asked for wins. Resolves
  // when nothing is moving any more. A scope that has to be found out first and cannot be ends in
  // `failed`, not in another workspace.
  open(scope: WindowScope | (() => Promise<WindowScope>)): Promise<void>;
};

export function createCoreHost(openCore: (scope: WindowScope) => Promise<Core>): CoreHost {
  let state: CoreState = { kind: "opening" };
  const listeners = new Set<() => void>();
  let latest = 0;
  let queue = Promise.resolve();
  const set = (next: CoreState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  async function move(wanted: Parameters<CoreHost["open"]>[0], request: number) {
    if (request !== latest) return;
    const leaving = state.kind === "open" ? state.core : null;
    set({ kind: "opening" });
    if (leaving) {
      // The screens go first: a title being typed is saved as its screen leaves.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await leaving.close().catch((error: unknown) => console.warn("Closing a workspace", error));
    }
    if (request !== latest) return;
    // Not known yet: whatever it is, the notes on this phone are something else to open.
    let isHosted = true;
    try {
      const scope = typeof wanted === "function" ? await wanted() : wanted;
      if (request !== latest) return;
      isHosted = scope.kind === "hosted";
      const core = await openCore(scope);
      if (request === latest) set({ kind: "open", core });
      else await core.close();
    } catch (error) {
      if (request === latest) set({ kind: "failed", hosted: isHosted, error });
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async open(scope) {
      const request = ++latest;
      queue = queue.then(() => move(scope, request));
      let waited;
      do {
        waited = queue;
        await waited;
      } while (waited !== queue);
    },
  };
}
