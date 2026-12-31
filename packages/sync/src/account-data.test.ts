import { afterEach, describe, expect, test } from "bun:test";

import { closeTestStores, createDoc, openTestStore } from "../test/store.ts";
import { waitFor } from "../test/wait.ts";
import { createSignedOutUsers, forgetSignedOutUsers, hasUnsyncedChanges } from "./account-data.ts";
import { createMemoryYjsPersistence } from "./collab/persistence.ts";
import type { ApiClient } from "./http.ts";
import type { SessionState } from "./session.ts";
import { createHostedSync } from "./sync.ts";
import { createObservable } from "./types.ts";
import type { KeyValueStorage } from "./types.ts";

afterEach(() => closeTestStores());

function memoryKv(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
}

describe("hasUnsyncedChanges", () => {
  test("an operation not uploaded yet", async () => {
    const { store } = await openTestStore();
    expect(await hasUnsyncedChanges(store)).toBe(false);
    await createDoc(store, { workspaceId: "ws-1", title: "Offline" });
    expect(await hasUnsyncedChanges(store)).toBe(true);
  });

  test("attachment bytes not uploaded yet", async () => {
    const { store } = await openTestStore();
    await store.uploads.set("att-1", "failed", "offline");
    expect(await hasUnsyncedChanges(store)).toBe(true);
    await store.uploads.set("att-1", "uploaded");
    expect(await hasUnsyncedChanges(store)).toBe(false);
  });

  test("a change the server refused, until it is dismissed", async () => {
    const { store } = await openTestStore();
    const api = { post: async () => ({ results: [] }) } as unknown as ApiClient;
    const session = createObservable<SessionState>({ status: "signed-out" });
    await store.meta.set("sync_rejected", JSON.stringify([{ operationId: "op-1" }]));
    expect(await hasUnsyncedChanges(store)).toBe(true);
    const sync = createHostedSync({ store, api, session, powersync: false });
    sync.dismissRejected();
    await waitFor(async () => !(await hasUnsyncedChanges(store)));
  });

  test("a page body edited offline", async () => {
    const { store } = await openTestStore();
    const bodies = createMemoryYjsPersistence();
    await bodies.setDirty("doc-1", true);
    expect(await hasUnsyncedChanges(store, bodies)).toBe(true);
  });
});

describe("forgetSignedOutUsers", () => {
  test("removes a signed-out account's copy, keeps one with unsynced changes and the current one", async () => {
    const kv = memoryKv();
    const list = createSignedOutUsers(kv);
    for (const id of ["synced", "unsynced", "current"]) await list.add(id);
    const removedCopies: string[] = [];
    const result = await forgetSignedOutUsers({
      kv,
      currentUserId: "current",
      unsynced: async (id) => id === "unsynced",
      remove: async (id) => void removedCopies.push(id),
    });
    expect(removedCopies).toEqual(["synced"]);
    expect(result).toEqual({ removed: ["synced"], kept: ["unsynced"] });
    expect(await list.list()).toEqual([]);
  });

  test("removes the copy of an account whose session ended once another signs in, unless it holds changes", async () => {
    const kv = memoryKv();
    const removedCopies: string[] = [];
    const start = (currentUserId: string | null) =>
      forgetSignedOutUsers({
        kv,
        currentUserId,
        unsynced: async (id) => id === "grace",
        remove: async (id) => void removedCopies.push(id),
      });
    await start("ada");
    await start(null);
    await start("ada");
    expect(removedCopies).toEqual([]);
    expect(await start("grace")).toEqual({ removed: ["ada"], kept: [] });
    expect(await start("linus")).toEqual({ removed: [], kept: ["grace"] });
    expect(removedCopies).toEqual(["ada"]);
  });

  test("a copy open elsewhere is tried again next time", async () => {
    const kv = memoryKv();
    await createSignedOutUsers(kv).add("busy");
    let open = true;
    const removedCopies: string[] = [];
    const options = {
      kv,
      currentUserId: null,
      unsynced: async () => false,
      remove: async (id: string) => {
        if (open) throw new Error("open in another tab");
        removedCopies.push(id);
      },
    };
    expect(await forgetSignedOutUsers(options)).toEqual({ removed: [], kept: [] });
    expect(await createSignedOutUsers(kv).list()).toEqual(["busy"]);
    open = false;
    expect(await forgetSignedOutUsers(options)).toEqual({ removed: ["busy"], kept: [] });
    expect(removedCopies).toEqual(["busy"]);
  });

  test("a deleted account's copy goes even with unsynced changes", async () => {
    const kv = memoryKv();
    const list = createSignedOutUsers(kv);
    await list.add("deleted", { deleted: true });
    await list.add("signed-out");
    const result = await forgetSignedOutUsers({
      kv,
      currentUserId: null,
      unsynced: async () => true,
      remove: async () => {},
    });
    expect(result).toEqual({ removed: ["deleted"], kept: ["signed-out"] });
    expect(await list.list()).toEqual([]);
    expect(await list.deleted()).toEqual([]);
  });
});
