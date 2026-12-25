import { afterEach, describe, expect, test } from "bun:test";

import type { Store } from "@lydie/store";

import { createFakeCore } from "../test/fake-core.ts";
import { closeTestStores, createDoc, openTestStore } from "../test/store.ts";
import type { Collab } from "./collab/collab.ts";
import { createMemoryYjsPersistence } from "./collab/persistence.ts";
import { createHostedBackendParts, forgetUnreadableWhenSynced } from "./hosted.ts";
import { createSession } from "./session.ts";
import { createObservable } from "./types.ts";
import type { SecretStorage } from "./types.ts";

afterEach(async () => {
  await closeTestStores();
});

function memorySecrets(): SecretStorage {
  const data = new Map<string, string>();
  return {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

describe("hosted window parts", () => {
  test("after a different user signs in, start does not connect the old database", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    let connects = 0;
    let closes = 0;
    const parts = await createHostedBackendParts({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      baseUrl: "http://core.test",
      version: "2026-11-12",
      secrets,
      session,
      openStore: async () => {
        const { store } = await openTestStore("synced");
        const db = Object.create(store.db) as Store["db"];
        db.connect = async () => void connects++;
        db.disconnect = async () => {};
        return {
          ...store,
          db,
          close: async () => {
            closes++;
            await store.close();
          },
        };
      },
      createRuntime: () => null,
    });
    await session.signIn({ email: "grace@x.dev", password: "password1234" });
    expect(parts.needsReopen.get()).toBe(true);
    await parts.start();
    expect(connects).toBe(0);
    await Promise.all([parts.close(), parts.close()]);
    expect(closes).toBe(1);
  });
});

test("an account's queued changes never go out as the account that signs in after it", async () => {
  const core = createFakeCore();
  const secrets = memorySecrets();
  const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
  await session.signIn({ email: "ada@x.dev", password: "password1234" });
  const { store } = await openTestStore("synced");
  const db = Object.create(store.db) as Store["db"];
  db.connect = async () => {};
  db.disconnect = async () => {};
  const parts = await createHostedBackendParts({
    scope: { kind: "hosted", workspaceId: "ws-1" },
    baseUrl: "http://core.test",
    version: "2026-11-12",
    secrets,
    session,
    openStore: async () => ({ ...store, db, close: async () => {} }),
    createRuntime: () => null,
    // A page whose copy is slow to read keeps the collab pool from closing at once.
    yjs: () => ({
      ...createMemoryYjsPersistence(),
      load: () => new Promise((resolve) => setTimeout(() => resolve([]), 100)),
    }),
  });
  await parts.start();
  parts.collab!.open("doc-1");
  session.markExpired();
  const { entry } = await createDoc(store, { workspaceId: "ws-1", title: "Ada's" });
  await session.signIn({ email: "grace@x.dev", password: "password1234" });
  await parts.close();
  expect(core.uploads).toEqual([]);
  expect((await store.oplog.list()).map((queued) => queued.id)).toEqual([entry.id]);
});

describe("forgetUnreadableWhenSynced", () => {
  test("catching up again during a pass runs another pass after it", async () => {
    const releases: Array<() => void> = [];
    let passes = 0;
    const collab = {
      forgetUnreadable: () => {
        passes++;
        return new Promise<number>((resolve) => releases.push(() => resolve(0)));
      },
    } as unknown as Collab;
    const synced = createObservable(true);
    const off = forgetUnreadableWhenSynced(collab, synced, async () => true);
    expect(passes).toBe(1);
    synced.set(false);
    synced.set(true);
    expect(passes).toBe(1);
    releases.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(passes).toBe(2);
    releases.shift()!();
    off();
  });
});
