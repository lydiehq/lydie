import { afterEach, describe, expect, test } from "bun:test";

import type { Store } from "@lydie/store";

import { startTestCollabServer } from "../test/collab-server.ts";
import { createFakeCore } from "../test/fake-core.ts";
import { closeTestStores, createDoc, openTestStore } from "../test/store.ts";
import { waitFor } from "../test/wait.ts";
import { createCollab } from "./collab/collab.ts";
import type { Collab } from "./collab/collab.ts";
import { createMemoryYjsPersistence } from "./collab/persistence.ts";
import {
  createHostedBackendParts,
  forgetUnreadableWhenSynced,
  pushPendingWhenSynced,
} from "./hosted.ts";
import { createSession } from "./session.ts";
import { REJECTED_KEY } from "./sync.ts";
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

test("the window's status names the changes the server refused, until they are dismissed", async () => {
  const core = createFakeCore();
  const secrets = memorySecrets();
  const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
  await session.signIn({ email: "ada@x.dev", password: "password1234" });
  const { store } = await openTestStore("synced");
  const refused = {
    operationId: "op-1",
    operation: "doc.updateBody",
    reason: { code: "conflict", message: "Their text was kept." },
    rejectedAt: "2026-12-31T00:00:00.000Z",
  };
  const saved = { ...refused, input: { id: "page" }, workspaceId: "ws-1", createdAt: "" };
  await store.meta.set(REJECTED_KEY, JSON.stringify([saved]));
  const parts = await createHostedBackendParts({
    scope: { kind: "hosted", workspaceId: "ws-1" },
    baseUrl: "http://core.test",
    version: "2026-11-12",
    secrets,
    session,
    openStore: async () => store,
    createRuntime: () => null,
  });
  const { backendStatus } = parts;
  await waitFor(() => backendStatus.get().rejected.length > 0, { what: "the refused change" });
  expect(backendStatus.get().rejected).toEqual([refused]);
  let isTold = false;
  backendStatus.subscribe(() => (isTold = true));
  parts.sync.dismissRejected();
  await waitFor(() => isTold && backendStatus.get().rejected.length === 0, { what: "none" });
  await parts.close();
});

test("every status of the window says syncing while a page's text is not sent", async () => {
  const core = createFakeCore();
  const secrets = memorySecrets();
  const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
  await session.signIn({ email: "ada@x.dev", password: "password1234" });
  const { store } = await openTestStore("synced");
  const db = Object.create(store.db) as Store["db"];
  db.connect = async () => {};
  db.disconnect = async () => {};
  const status = createObservable({ ...store.status.get(), sync: "synced" as const });
  const parts = await createHostedBackendParts({
    scope: { kind: "hosted", workspaceId: "ws-1" },
    baseUrl: "http://core.test",
    version: "2026-11-12",
    secrets,
    session,
    openStore: async () => ({ ...store, db, status }),
    createRuntime: () => null,
    yjs: () => createMemoryYjsPersistence(),
  });
  await parts.start();
  const said = () => [
    parts.status.get().state,
    parts.sync.status.get().state,
    parts.backendStatus.get().sync,
  ];
  await waitFor(() => said()[0] === "synced", { what: "the rows" });
  let isTold = false;
  parts.backendStatus.subscribe(() => (isTold = true));
  // No server has this page, so its text goes nowhere.
  const doc = parts.collab!.open("page");
  await doc.loaded;
  doc.ydoc.getText("body").insert(0, "typed");
  await waitFor(() => isTold && said()[0] !== "synced", { what: "the text" });
  expect(said()).toEqual(["syncing", "syncing", "syncing"]);
  await parts.close();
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
    const off = forgetUnreadableWhenSynced(collab, synced, async (ids) => new Set(ids));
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

describe("pushPendingWhenSynced", () => {
  // simulation/found/text-of-a-closed-page-waits-for-a-restart.json
  test("text of a page closed before the server had it is sent without the page being opened", async () => {
    const server = await startTestCollabServer();
    const persistence = createMemoryYjsPersistence();
    // The server has the page once its row has been uploaded and come back.
    let isThere = false;
    const collab = createCollab({
      token: async () => ({
        url: server.url,
        token: "ada#1",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      }),
      persistence,
      gate: (_, signal) =>
        isThere
          ? Promise.resolve()
          : new Promise((_, reject) => signal.addEventListener("abort", () => reject())),
      idleDisconnectMs: 0,
    });
    const synced = createObservable(false);
    const off = pushPendingWhenSynced(collab, synced);
    const typeAndClose = async (id: string) => {
      const doc = collab.open(id);
      await doc.loaded;
      doc.ydoc.getText("body").insert(0, "typed");
      doc.release();
    };
    try {
      await typeAndClose("new-page");
      await waitFor(() => Object.keys(collab.status.get().documents).length === 0);
      expect(await persistence.dirty()).toEqual(["new-page"]);
      isThere = true;
      synced.set(true);
      await waitFor(async () => (await persistence.dirty()).length === 0);
      // Sync stays caught up: nothing but the closing itself says there is text to send.
      await typeAndClose("old-page");
      await waitFor(async () => (await persistence.stored()).includes("old-page"));
      await waitFor(async () => (await persistence.dirty()).length === 0);
    } finally {
      off();
      await collab.close();
      await server.stop();
    }
  });
});
