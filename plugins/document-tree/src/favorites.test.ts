import { describe, expect, test } from "bun:test";

import type { AppApi, Backend, BackendStatus, DocWithBody, LiveState } from "@lydie/plugin-api";

import { favoritesOf, watchFavoriteDocs } from "./favorites.ts";

// A backend whose favorites live in an array, as the store's live query would report them.
function fakeApp(options: { stored?: unknown; awaitingFirstSync?: boolean; live?: string[] } = {}) {
  let rows: { id: string; workspaceId: string; documentId: string; createdAt: string }[] = [];
  let state: LiveState<(typeof rows)[number]> = { data: rows, isLoading: false, error: undefined };
  const listeners = new Set<() => void>();
  const statusListeners = new Set<() => void>();
  let status: BackendStatus = {
    sync: "synced",
    pendingOperations: 0,
    pendingUploads: 0,
    conflicts: 0,
    lastSyncedAt: null,
    error: null,
    awaitingFirstSync: options.awaitingFirstSync ?? false,
  };
  const live = new Set(options.live ?? ["a", "b", "c"]);
  const calls: string[] = [];
  const emit = () => {
    state = { ...state, data: rows };
    for (const listener of [...listeners]) listener();
  };
  let n = 0;
  const backend = {
    info: { workspaceId: "ws" },
    live: () => ({
      key: "favorites",
      getSnapshot: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    ops: {
      favorite: {
        async add({ documentId }: { documentId: string }, opts?: { history?: boolean }) {
          calls.push(`add ${documentId}${opts?.history === false ? " (no history)" : ""}`);
          if (!live.has(documentId)) throw new Error("not_found");
          if (rows.some((r) => r.documentId === documentId)) return;
          rows = [...rows, { id: String(n++), workspaceId: "ws", documentId, createdAt: "" }];
          emit();
        },
        async remove({ documentId }: { documentId: string }) {
          calls.push(`remove ${documentId}`);
          rows = rows.filter((r) => r.documentId !== documentId);
          emit();
        },
      },
    },
    status: {
      get: () => status,
      subscribe(listener: () => void) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    },
  };
  const values = new Map<string, unknown>(
    options.stored === undefined ? [] : [["favorites:ws", options.stored]],
  );
  const app = {
    backend,
    historyScope: () => "tab-1",
    storage: {
      get: (key: string) => values.get(key) ?? null,
      set(key: string, value: unknown) {
        if (value === null) values.delete(key);
        else values.set(key, value);
      },
    },
  } as unknown as AppApi;
  const synced = () => {
    status = { ...status, awaitingFirstSync: false };
    for (const listener of [...statusListeners]) listener();
  };
  return { app, values, calls, synced };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("favorites", () => {
  test("toggle adds and removes through the operations, in the order added", async () => {
    const { app, calls } = fakeApp();
    const favorites = favoritesOf(app);
    let changes = 0;
    const off = favorites.subscribe(() => changes++);
    expect(favorites.ids()).toEqual([]);
    expect(await favorites.toggle("a")).toBe(true);
    expect(await favorites.toggle("b")).toBe(true);
    expect(favorites.ids()).toEqual(["a", "b"]);
    expect(favorites.ids()).toBe(favorites.ids());
    expect(favorites.has("a")).toBe(true);
    expect(await favorites.toggle("a")).toBe(false);
    expect(favorites.ids()).toEqual(["b"]);
    expect(calls).toEqual(["add a", "add b", "remove a"]);
    expect(changes).toBe(3);
    expect(favoritesOf(app)).toBe(favorites);
    off();
  });

  test("adds the favorites this device kept before, once, then forgets them", async () => {
    const { app, values, calls } = fakeApp({ stored: ["a", 3, "gone", "c"] });
    const favorites = favoritesOf(app);
    await settle();
    expect(favorites.ids()).toEqual(["a", "c"]);
    expect(calls).toEqual(["add a (no history)", "add gone (no history)", "add c (no history)"]);
    expect(values.has("favorites:ws")).toBe(false);
  });

  test("a hosted window waits for its first sync before adding them", async () => {
    const { app, calls, synced } = fakeApp({ stored: ["a"], awaitingFirstSync: true });
    const favorites = favoritesOf(app);
    await settle();
    expect(calls).toEqual([]);
    synced();
    await settle();
    expect(favorites.ids()).toEqual(["a"]);
  });

  test("setAll adds the missing ones after the others and removes them all", async () => {
    const { app, calls } = fakeApp({ live: ["a", "b", "c", "x"] });
    const favorites = favoritesOf(app);
    await favorites.toggle("b");
    await favorites.toggle("x");
    calls.length = 0;

    await favorites.setAll(["a", "b", "c"], true);
    expect(favorites.ids()).toEqual(["b", "x", "a", "c"]);
    expect(calls).toEqual(["add a", "add c"]);

    await favorites.setAll(["a", "b", "c"], false);
    expect(favorites.ids()).toEqual(["x"]);
  });

  test("shows live documents only, in order, with a stable snapshot", () => {
    const state = (document: object | null): LiveState<DocWithBody> => ({
      data: document ? [{ document, body: null } as DocWithBody] : [],
      isLoading: false,
      error: undefined,
    });
    const states: Record<string, LiveState<DocWithBody>> = {
      a: state({ id: "a", deletedAt: null }),
      trashed: state({ id: "trashed", deletedAt: "2026-11-13T00:00:00.000Z" }),
      gone: state(null),
      b: state({ id: "b", deletedAt: null }),
    };
    const listeners = new Set<() => void>();
    const backend = {
      live: (_name: string, { id }: { id: string }) => ({
        key: id,
        getSnapshot: () => states[id]!,
        subscribe(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      }),
    } as unknown as Backend;
    const watch = watchFavoriteDocs(backend, ["a", "trashed", "gone", "b"]);
    let calls = 0;
    const off = watch.subscribe(() => calls++);
    const first = watch.docs();
    expect(first.map((d) => d.id)).toEqual(["a", "b"]);
    expect(watch.docs()).toBe(first);

    // Restored from the trash: back in its place.
    states.trashed = state({ id: "trashed", deletedAt: null });
    for (const listener of [...listeners]) listener();
    expect(calls).toBeGreaterThan(0);
    expect(watch.docs().map((d) => d.id)).toEqual(["a", "trashed", "b"]);
    off();
    expect(listeners.size).toBe(0);
  });
});
