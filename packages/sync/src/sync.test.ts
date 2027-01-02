import { afterEach, describe, expect, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";
import { syncStateOf } from "@lydie/store";
import type { Store } from "@lydie/store";

import { createFakeCore, testUuid } from "../test/fake-core.ts";
import { closeTestStores, createDoc, openTestStore, renameDoc, trashDoc } from "../test/store.ts";
import { waitFor } from "../test/wait.ts";
import { createApiClient } from "./http.ts";
import type { SessionState } from "./session.ts";
import {
  createHostedSync,
  deriveStatus,
  OUTDATED_MESSAGE,
  STALLED_MESSAGE,
  toBackendStatus,
  withPageText,
} from "./sync.ts";
import { createObservable } from "./types.ts";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await closeTestStores();
});

const storeStatus = {
  sync: "synced" as const,
  pendingOperations: 0,
  pendingUploads: 0,
  conflicts: 0,
  lastSyncedAt: "2026-11-13T00:00:00.000Z",
  error: null,
};
const facts = {
  session: "signed-in" as const,
  store: storeStatus,
  uploadError: null,
  retryAt: null,
  uploading: {},
  rejected: 0,
  started: true,
  openedAt: Date.parse("2026-11-12T23:00:00.000Z"),
};

describe("status model", () => {
  test("rows that are synced are still syncing while a page's text is not sent; no other state changes", () => {
    const rows = createObservable("synced");
    const hasUnsentText = createObservable(false);
    const status = withPageText(rows, hasUnsentText, (s) => (s === "synced" ? "syncing" : s));
    const heard: string[] = [];
    const off = status.subscribe((s) => heard.push(s));
    expect(status.get()).toBe("synced");
    hasUnsentText.set(true);
    rows.set("offline");
    rows.set("synced");
    hasUnsentText.set(false);
    expect(heard).toEqual(["syncing", "offline", "syncing", "synced"]);
    off();
    rows.set("error");
    expect(heard).toHaveLength(4);
  });

  test("derives one state from session, PowerSync and the upload queue", () => {
    expect(deriveStatus(facts).state).toBe("synced");
    expect(
      deriveStatus({ ...facts, store: { ...storeStatus, pendingOperations: 3 } }),
    ).toMatchObject({ state: "syncing", pendingOperations: 3 });
    expect(deriveStatus({ ...facts, session: "expired" }).state).toBe("auth-expired");
    expect(deriveStatus({ ...facts, session: "signed-out" }).state).toBe("signed-out");
    expect(
      deriveStatus({ ...facts, uploadError: { message: "fetch failed", offline: true } }).state,
    ).toBe("offline");
    expect(
      deriveStatus({ ...facts, uploadError: { message: "502", offline: false } }),
    ).toMatchObject({ state: "error", error: "502", reason: "upload" });
    expect(deriveStatus({ ...facts, store: { ...storeStatus, sync: "connecting" } }).state).toBe(
      "connecting",
    );
  });

  test("a connection PowerSync could not make is offline unless the core answers", () => {
    const failed = { ...storeStatus, sync: "error" as const, error: "Failed to fetch" };
    expect(deriveStatus({ ...facts, store: failed, reach: "unreachable" })).toMatchObject({
      state: "offline",
      awaitingFirstSync: false,
    });
    expect(deriveStatus({ ...facts, store: failed, reach: "reachable" })).toMatchObject({
      state: "error",
      error: "Failed to fetch",
    });
    // Not asked yet: no failure is shown for the moment the answer takes.
    expect(deriveStatus({ ...facts, store: failed })).toMatchObject({
      state: "connecting",
      error: null,
    });
  });

  test("a stuck connect is an error, unless sync runs anyway", () => {
    const offline = { ...storeStatus, sync: "offline" as const };
    expect(deriveStatus({ ...facts, store: offline, stalled: true })).toMatchObject({
      state: "error",
      error: STALLED_MESSAGE,
      stalled: true,
      // Nothing is on its way: the tree shows what this device has instead of skeletons.
      awaitingFirstSync: false,
    });
    expect(deriveStatus({ ...facts, store: offline })).toMatchObject({
      state: "offline",
      stalled: false,
    });
    // Shared workers another tab started may sync for this one.
    expect(deriveStatus({ ...facts, stalled: true })).toMatchObject({
      state: "synced",
      stalled: false,
    });
    expect(deriveStatus({ ...facts, stalled: true, session: "expired" }).state).toBe(
      "auth-expired",
    );
  });

  test("an error has a reason, and a download that is being taken up again is none", () => {
    const failing = (error: string) => ({
      ...facts,
      store: { ...storeStatus, sync: "error" as const, error },
      reach: "reachable" as const,
    });
    const told = (more: object, error = "terminated") => {
      const { state, reason } = deriveStatus({ ...failing(error), ...more });
      return [state, reason];
    };
    expect(told({ download: "failed" })).toEqual(["error", "download"]);
    expect(told({ isDownloadError: false })).toEqual(["error", "checkpoint"]);
    expect(told({}, "database or disk is full")).toEqual(["error", "storage-full"]);
    expect(told({ outdated: true })).toEqual(["error", "outdated"]);
    expect(told({ download: "refused" })).toEqual(["auth-expired", "token-refused"]);
    expect(told({ download: "retrying" })).toEqual(["connecting", null]);
    expect(told({ download: "retrying", reach: "unreachable" })).toEqual(["offline", null]);
    expect(deriveStatus(facts).reason).toBeNull();
  });

  test("maps onto the plugin API's BackendStatus", () => {
    expect(toBackendStatus(deriveStatus({ ...facts, session: "expired" }), [])).toEqual({
      sync: "error",
      pendingOperations: 0,
      pendingUploads: 0,
      conflicts: 0,
      lastSyncedAt: "2026-11-13T00:00:00.000Z",
      error: "auth-expired",
      awaitingFirstSync: false,
      rejected: [],
    });
    expect(toBackendStatus(deriveStatus(facts), []).sync).toBe("synced");
  });

  test("awaits the first sync until PowerSync completes one after the engine opened", () => {
    const opened = { ...facts, openedAt: Date.parse("2026-11-13T00:00:00.400Z") };
    const before = { ...storeStatus, lastSyncedAt: "2026-11-12T22:00:00.000Z" };
    expect(deriveStatus({ ...opened, store: { ...before, sync: "connecting" } })).toMatchObject({
      awaitingFirstSync: true,
    });
    // An earlier session's sync reads as "synced" until the first checkpoint: still waiting.
    expect(deriveStatus({ ...opened, store: before }).awaitingFirstSync).toBe(true);
    expect(
      deriveStatus({ ...opened, started: false, store: { ...storeStatus, lastSyncedAt: null } }),
    ).toMatchObject({ state: "offline", awaitingFirstSync: true });
    // Whole-second timestamps: a sync in the same second as the engine opened counts.
    expect(deriveStatus(opened).awaitingFirstSync).toBe(false);
    // Not reaching the server, or nobody signed in: nothing is on its way.
    expect(
      deriveStatus({ ...opened, store: { ...before, sync: "error", error: "fetch failed" } })
        .awaitingFirstSync,
    ).toBe(false);
    expect(
      deriveStatus({ ...opened, store: before, session: "signed-out" }).awaitingFirstSync,
    ).toBe(false);
  });
});

// `existing`: the database of an earlier engine, as after a restart.
async function engine(existing?: Store) {
  const store = existing ?? (await openTestStore()).store;
  const core = createFakeCore();
  const session = createObservable<SessionState>({
    status: "signed-in",
    user: { id: "user-1", email: "", name: "", image: null },
    token: "token-1",
  });
  const outdated = createObservable(false);
  const api = createApiClient({
    baseUrl: "http://core.test",
    token: () => "token-1",
    fetch: core.fetch,
    onOutdated: (value) => outdated.set(value),
    onUnauthorized: () => {
      const current = session.get();
      if (current.status === "signed-in") session.set({ status: "expired", user: current.user });
    },
  });
  const sync = createHostedSync({
    store,
    api,
    session,
    backoff: { baseMs: 5, maxMs: 20, jitter: false },
    // No PowerSync Service here; the PowerSync side is covered by connector.test.ts and the live suite.
    powersync: false,
    outdated,
  });
  stops.push(() => sync.stop());
  return { store, core, session, sync };
}

// Upload requests wait until `release()`, and fail as fetch does when their signal aborts.
async function engineWithHeldUploads() {
  const { store } = await openTestStore();
  const fake = createFakeCore();
  let holding = true;
  let waiting: Array<() => void> = [];
  const core = Object.assign(fake, { held: 0 });
  const fetch = (input: string, init?: RequestInit) => {
    if (!holding || !input.endsWith("/v1/sync/upload")) return fake.fetch(input, init);
    core.held++;
    return new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      waiting.push(() => resolve(fake.fetch(input, init)));
    });
  };
  const session = createObservable<SessionState>({
    status: "signed-in",
    user: { id: "user-1", email: "", name: "", image: null },
    token: "token-1",
  });
  const sync = createHostedSync({
    store,
    api: createApiClient({ baseUrl: "http://core.test", token: () => "token-1", fetch }),
    session,
    backoff: { baseMs: 5, maxMs: 20, jitter: false },
    powersync: false,
  });
  stops.push(() => sync.stop());
  const release = () => {
    holding = false;
    for (const resume of waiting.splice(0)) resume();
    waiting = [];
  };
  return { store, core, sync, release };
}

// PowerSync whose connect never returns, as when its shared workers are stuck behind another
// tab's (two builds open at once).
function stuckConnect(store: Store): Store {
  const db = Object.create(store.db) as Store["db"];
  db.connect = () => new Promise<never>(() => {});
  db.disconnect = async () => {};
  return { ...store, db };
}

// A store whose PowerSync status the test sets.
function withStatus(store: Store) {
  const status = createObservable(store.status.get());
  return { store: { ...store, status }, status };
}

describe("hosted sync engine", () => {
  test("PowerSync failing to connect reads as offline while the core cannot be reached", async () => {
    const opened = await openTestStore();
    const { store, status } = withStatus(opened.store);
    const core = createFakeCore();
    let down = true;
    core.hook = () => (down ? "network" : undefined);
    const session = createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    });
    const sync = createHostedSync({
      store,
      api: createApiClient({
        baseUrl: "http://core.test",
        token: () => "token-1",
        fetch: core.fetch,
      }),
      session,
      backoff: { baseMs: 5, maxMs: 20, jitter: false },
      powersync: false,
    });
    stops.push(() => sync.stop());
    await sync.start();
    status.set({ ...status.get(), sync: "error", error: "Failed to fetch" });
    await waitFor(() => sync.status.get().state === "offline", { what: "offline" });

    // The core answers and PowerSync still fails: that is a sync problem.
    down = false;
    await waitFor(() => sync.status.get().state === "error", { what: "sync problem" });
    expect(sync.status.get().error).toBe("Failed to fetch");

    status.set({ ...status.get(), sync: "synced", error: null });
    expect(sync.status.get().state).toBe("synced");
  });

  test("one question to the core that is cut off does not make the device offline", async () => {
    const opened = await openTestStore();
    const { store, status } = withStatus(opened.store);
    const core = createFakeCore();
    let asked = 0;
    core.hook = ({ path }) => (path === "/health" && ++asked === 1 ? "network" : undefined);
    const sync = createHostedSync({
      store,
      api: createApiClient({
        baseUrl: "http://core.test",
        token: () => "token-1",
        fetch: core.fetch,
      }),
      session: createObservable<SessionState>({
        status: "signed-in",
        user: { id: "user-1", email: "", name: "", image: null },
        token: "token-1",
      }),
      backoff: { baseMs: 5, maxMs: 20, jitter: false },
      powersync: false,
    });
    stops.push(() => sync.stop());
    await sync.start();
    const said = new Set<string>();
    sync.status.subscribe(({ state }) => said.add(state));
    status.set({ ...status.get(), sync: "error", error: "terminated" });
    await waitFor(() => sync.status.get().state === "error", { what: "the second answer" });
    expect(said).not.toContain("offline");
  });

  test("uploads while PowerSync's connect is stuck, and says sync is not starting", async () => {
    const { store } = await openTestStore();
    const core = createFakeCore();
    const session = createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    });
    const sync = createHostedSync({
      store: stuckConnect(store),
      api: createApiClient({
        baseUrl: "http://core.test",
        token: () => "token-1",
        fetch: core.fetch,
      }),
      session,
      backoff: { baseMs: 5, maxMs: 20, jitter: false },
      powersync: { connectTimeoutMs: 50 },
    });
    stops.push(() => sync.stop());
    void sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Written meanwhile" });
    await waitFor(() => core.applied.length === 1, { what: "upload without PowerSync" });
    await waitFor(() => sync.status.get().state === "error", { what: "stalled" });
    expect(sync.status.get()).toMatchObject({
      error: STALLED_MESSAGE,
      stalled: true,
      awaitingFirstSync: false,
    });
    await sync.stop();
    expect(sync.status.get()).toMatchObject({ state: "offline", stalled: false });
  });

  test("uploads as soon as an operation is queued, and reports pending counts", async () => {
    const { store, core, sync } = await engine();
    await sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Top", teamspaceId: "ts-1" });
    await waitFor(() => core.applied.length === 1, { what: "upload" });
    expect((core.applied[0]!.input as { teamspaceId?: string }).teamspaceId).toBe("ts-1");
    await waitFor(() => sync.status.get().pendingOperations === 0, { what: "count" });
  });

  test("surfaces rejected changes until dismissed", async () => {
    const { store, core, sync } = await engine();
    core.decide = () => ({
      status: "rejected",
      error: { code: "forbidden", message: "Read only" },
    });
    await createDoc(store, { workspaceId: "ws-1", title: "Nope" });
    await sync.flush();
    expect(sync.rejected.get()).toEqual([
      expect.objectContaining({
        operation: "doc.create",
        reason: expect.objectContaining({ code: "forbidden" }),
      }),
    ]);
    expect(sync.status.get().rejected).toBe(1);
    sync.dismissRejected();
    expect(sync.status.get().rejected).toBe(0);
  });

  test("keeps rejected changes across a restart until dismissed", async () => {
    const first = await engine();
    first.core.decide = () => ({
      status: "rejected",
      error: { code: "forbidden", message: "Read only" },
    });
    const { id } = await createDoc(first.store, { workspaceId: "ws-1", title: "Nope" });
    await first.sync.flush();
    await waitFor(async () => (await first.store.meta.get("sync_rejected"))?.includes(id), {
      what: "saved",
    });
    await first.sync.stop();

    const second = await engine(first.store);
    await waitFor(() => second.sync.rejected.get().length === 1, { what: "restored" });
    expect(second.sync.rejected.get()[0]).toMatchObject({
      operation: "doc.create",
      reason: { code: "forbidden" },
    });
    expect(second.sync.status.get().rejected).toBe(1);
    second.sync.dismissRejected();
    await waitFor(async () => (await first.store.meta.get("sync_rejected")) === "[]", {
      what: "dismissal saved",
    });
    await second.sync.stop();

    const third = await engine(first.store);
    await third.sync.flush();
    expect(third.sync.rejected.get()).toEqual([]);
  });

  test("a refused change names its page as it was before, which the server is not sent", async () => {
    const { core, store, sync } = await engine((await openTestStore()).store);
    const make = async (title: string) =>
      (await createDoc(store, { workspaceId: "ws-1", title })).id;
    const [plan, old] = [await make("Plan"), await make("Old notes")];
    const gone = testUuid();
    const sent: object[] = [];
    core.decide = (entry) => {
      sent.push(entry);
      return { status: "rejected", error: { code: "forbidden", message: "Read only" } };
    };
    await renameDoc(store, plan, "Budget");
    await trashDoc(store, old);
    const actor = { type: "user", id: "user-1" } as const;
    await createRuntime({ ...store.ports, actor, ids: { uuid: testUuid } }).ops.doc.purge({
      id: old,
    });
    // Queued by a version that kept no titles.
    const queue = (id: string) =>
      store.db.execute(
        `INSERT INTO operation_log (id, operation, input, actor, workspace_id, created_at, version)
         VALUES (?, 'doc.updateBody', ?, '{"type":"user","id":"user-1"}', 'ws-1', ?, '1')`,
        [testUuid(), JSON.stringify({ id, markdown: "x" }), new Date().toISOString()],
      );
    await queue(plan);
    await queue(gone);
    await sync.flush();
    expect(sync.rejected.get().map((r) => [r.operation, r.pageTitle])).toEqual([
      ["doc.create", "Plan"],
      ["doc.create", "Old notes"],
      ["doc.rename", "Plan"],
      ["doc.delete", "Old notes"],
      ["doc.purge", "Old notes"],
      ["doc.updateBody", "Budget"],
      ["doc.updateBody", null],
    ]);
    expect(sent).toHaveLength(7);
    expect(sent.some((entry) => "title" in entry)).toBe(false);
  });

  test("a dismissal while the saved list loads applies to it", async () => {
    const { store } = await openTestStore();
    const change = {
      operationId: "op-1",
      operation: "doc.rename",
      input: {},
      workspaceId: "ws-1",
      createdAt: "2026-11-13T00:00:00.000Z",
      reason: { code: "forbidden", message: "Read only" },
      rejectedAt: "2026-11-13T00:00:01.000Z",
    };
    await store.meta.set("sync_rejected", JSON.stringify([change]));
    const { sync } = await engine(store);
    sync.dismissRejected(["op-1"]);
    await waitFor(async () => (await store.meta.get("sync_rejected")) === "[]", {
      what: "dismissal saved",
    });
    expect(sync.rejected.get()).toEqual([]);
  });

  test("ignores a saved list it cannot read", async () => {
    const { store } = await openTestStore();
    await store.meta.set("sync_rejected", "{not json");
    const { sync } = await engine(store);
    await sync.flush();
    expect(sync.rejected.get()).toEqual([]);
  });

  test("retries after a 5xx storm with backoff and shows the error meanwhile", async () => {
    const { store, core, sync } = await engine();
    let failures = 8;
    core.hook = ({ path }) =>
      path === "/v1/sync/upload" && failures-- > 0
        ? new Response("{}", { status: 503 })
        : undefined;
    await sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Eventually" });
    await waitFor(() => sync.status.get().state === "error" && sync.status.get().retryAt, {
      what: "error state with a retry time",
    });
    await waitFor(() => core.applied.length === 1, { what: "eventual upload" });
    await waitFor(() => sync.status.get().error === null, { what: "error cleared" });
  });

  test("a build the core refuses as too old keeps its changes and says to update", async () => {
    const { store, core, sync } = await engine();
    let refusing = true;
    core.hook = ({ path }) =>
      refusing && path === "/v1/sync/upload"
        ? new Response(
            JSON.stringify({ error: { code: "client_outdated", message: "Update Lydie" } }),
            { status: 426, headers: { "content-type": "application/json" } },
          )
        : undefined;
    await sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Written offline" });
    await waitFor(() => sync.status.get().outdated, { what: "outdated" });
    expect(sync.status.get()).toMatchObject({ state: "error", error: OUTDATED_MESSAGE });
    expect(sync.rejected.get()).toEqual([]);
    expect(await store.oplog.list()).toHaveLength(1);
    expect(core.applied).toHaveLength(0);

    refusing = false;
    await waitFor(() => core.applied.length === 1, {
      what: "upload once the core takes the build",
    });
    expect(core.applied[0]?.operation).toBe("doc.create");
    await waitFor(() => !sync.status.get().outdated, { what: "outdated cleared" });
  });

  test("a different user signing in after a stop does not connect PowerSync", async () => {
    const { store } = await openTestStore();
    let connects = 0;
    const db = Object.create(store.db) as Store["db"];
    db.connect = async () => {
      connects++;
    };
    db.disconnect = async () => {};
    const user = (id: string) => ({ id, email: "", name: "", image: null });
    const session = createObservable<SessionState>({
      status: "signed-in",
      user: user("user-1"),
      token: "token-1",
    });
    const sync = createHostedSync({
      store: { ...store, db },
      api: createApiClient({ baseUrl: "http://core.test", token: () => null }),
      session,
      powersync: {},
    });
    stops.push(() => sync.stop());
    // As createHostedBackendParts does: subscribed before the engine starts, so it runs first.
    session.subscribe((next) => {
      if (next.status === "signed-in" && next.user.id !== "user-1") void sync.stop();
    });
    await sync.start();
    expect(connects).toBe(1);
    session.set({ status: "signed-out" });
    session.set({ status: "signed-in", user: user("user-2"), token: "token-2" });
    await sync.stop();
    expect(connects).toBe(1);
  });

  test("an upload aborted by stop leaves no error behind for the next start", async () => {
    const { store, core, sync, release } = await engineWithHeldUploads();
    await sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Held" });
    await waitFor(() => core.held > 0, { what: "upload in flight" });
    await sync.stop();
    expect(sync.status.get().error).toBeNull();
    release();
    await sync.start();
    expect(sync.status.get().error).toBeNull();
    await waitFor(() => core.applied.length === 1, { what: "upload after restart" });
  });

  test("start while stopping waits for the stop; flush refuses once stopped", async () => {
    const { store, core, sync, release } = await engineWithHeldUploads();
    await sync.start();
    await createDoc(store, { workspaceId: "ws-1", title: "Held" });
    await waitFor(() => core.held > 0, { what: "upload in flight" });
    await Promise.all([sync.stop(), sync.start()]);
    release();
    await waitFor(() => core.applied.length === 1, { what: "upload by the restarted engine" });
    expect(sync.status.get().error).toBeNull();

    await sync.stop();
    let flushError: unknown = null;
    await sync.flush().catch((error: unknown) => (flushError = error));
    expect(flushError).toBeInstanceOf(Error);
  });

  test("a 401 stops uploads (auth-expired); a new sign-in resumes them", async () => {
    const { store, core, session, sync } = await engine();
    await sync.start();
    core.sessions.clear();
    await createDoc(store, { workspaceId: "ws-1", title: "Queued" });
    await waitFor(() => sync.status.get().state === "auth-expired", { what: "auth-expired" });
    expect(core.applied).toHaveLength(0);
    core.sessions.set("token-1", "user-1");
    session.set({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    });
    await waitFor(() => core.applied.length === 1, { what: "upload after sign-in" });
  });
});

test("a file the server refuses is among the refused changes, by name, until it is sent after all", async () => {
  const { store } = await openTestStore();
  const core = createFakeCore();
  const bytes = new TextEncoder().encode("x");
  const doc = await createDoc(store, { workspaceId: "ws-1", title: "Doc" });
  const now = new Date().toISOString();
  await store.ports.db.write((tx) =>
    tx.attachments!.insert({
      id: "file-1",
      workspaceId: "ws-1",
      documentId: doc.id,
      filename: "setup.exe",
      contentType: "application/x-msdownload",
      size: 1,
      sha256: "abc",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user-1",
      updatedBy: "user-1",
    }),
  );
  const sync = createHostedSync({
    store,
    api: createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    }),
    session: createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    }),
    blob: { get: async () => bytes, put: async () => {}, delete: async () => {} },
    put: async () => {},
    powersync: false,
  });
  stops.push(() => sync.stop());
  await sync.start();
  await waitFor(() => sync.rejected.get().length > 0);
  expect(sync.rejected.get()).toMatchObject([
    {
      operationId: "file-1",
      operation: "attachment.upload",
      reason: {
        code: "invalid_input",
        message: "“setup.exe” was not sent: Files of this type cannot be attached",
      },
    },
  ]);
  await waitFor(() => sync.status.get().state !== "error" && sync.status.get().rejected === 1);

  await store.db.execute("UPDATE attachments SET content_type = 'text/plain' WHERE id = 'file-1'");
  await store.uploads.set("file-1", "local");
  await waitFor(() => sync.rejected.get().length === 0);
  expect((await store.uploads.get("file-1"))?.state).toBe("uploaded");
});

// simulation/found/error-stays-after-a-lost-checkpoint-request.json
test("an error PowerSync keeps after it asked again and synced is over", async () => {
  const core = createFakeCore();
  const { store } = await openTestStore("synced");
  const listeners = new Set<{ statusChanged?: () => void }>();
  const at = (second: number) => new Date(Date.UTC(2027, 0, 4, 9, 8, second));
  let current = { connected: true, hasSynced: true, lastSyncedAt: at(0), dataFlowStatus: {} };
  const db = Object.create(store.db, {
    currentStatus: { get: () => current },
    registerListener: {
      value: (listener: { statusChanged?: () => void }) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  }) as Store["db"];
  const statusOf = () => ({
    ...storeStatus,
    sync: syncStateOf("synced", current as never),
    error: "uploadError" in current.dataFlowStatus ? "network down" : null,
  });
  const status = createObservable(statusOf(), (a, b) => JSON.stringify(a) === JSON.stringify(b));
  const engine = createHostedSync({
    store: { ...store, db, status } as unknown as Store,
    api: createApiClient({ baseUrl: "http://core.test", token: () => "t", fetch: core.fetch }),
    session: createObservable<SessionState>({
      status: "signed-in",
      user: { id: "ada", email: "ada@x.dev", name: "Ada" } as never,
      token: "t",
    }),
    powersync: false,
  });
  stops.push(() => engine.stop());
  await engine.start();
  const say = (next: Partial<typeof current>) => {
    current = { ...current, ...next };
    for (const { statusChanged } of listeners) statusChanged?.();
    status.set(statusOf());
  };
  const lost = { uploadError: new Error("network down") };
  say({ dataFlowStatus: lost });
  await waitFor(() => engine.status.get().state === "error", { what: "the core to answer" });
  expect(engine.status.get()).toMatchObject({ state: "error", error: "network down" });
  say({ dataFlowStatus: { ...lost, downloading: { totalOperations: 1 } } });
  expect(engine.status.get().state).toBe("error");
  say({ dataFlowStatus: lost, lastSyncedAt: at(5) });
  expect(engine.status.get()).toMatchObject({ state: "synced", error: null });
  // PowerSync takes a stream that ended up again.
  say({ connected: false });
  expect(engine.status.get().state).toBe("connecting");
  say({ connected: true, dataFlowStatus: { uploadError: new Error("network down") } });
  await waitFor(() => engine.status.get().state === "error", { what: "the core to answer" });
});

// simulation/found/a-checkpoint-request-cut-off-with-the-connection.json
test("a checkpoint request cut off with the connection is no error once that is back, and the next one is", async () => {
  const { store } = await openTestStore();
  const core = createFakeCore();
  const listeners = new Set<{ statusChanged?: () => void }>();
  let current: object = { connected: true, connecting: false, hasSynced: true, dataFlowStatus: {} };
  const db = Object.create(store.db, {
    currentStatus: { get: () => current },
    registerListener: {
      value: (listener: { statusChanged?: () => void }) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  }) as Store["db"];
  const statusOf = () => ({ ...storeStatus, sync: syncStateOf("synced", current as never) });
  const status = createObservable(statusOf(), (a, b) => JSON.stringify(a) === JSON.stringify(b));
  const engine = createHostedSync({
    store: { ...store, db, status } as unknown as Store,
    api: createApiClient({ baseUrl: "http://core.test", token: () => "t", fetch: core.fetch }),
    session: createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "t",
    }),
    backoff: { baseMs: 5, maxMs: 20, jitter: false },
    powersync: false,
  });
  stops.push(() => engine.stop());
  await engine.start();
  const said = new Set<string>();
  engine.status.subscribe(({ state }) => said.add(state));
  const say = async (connected: boolean, dataFlowStatus: object) => {
    current = { connected, connecting: false, hasSynced: true, dataFlowStatus };
    status.set(statusOf());
    for (const { statusChanged } of listeners) statusChanged?.();
    // Time for the core to answer that it can be reached.
    await new Promise((resolve) => setTimeout(resolve, 30));
  };
  const uploadError = new Error("connection reset");
  await say(false, { uploadError, downloadError: new Error("terminated") });
  await say(true, { uploadError });
  expect([...said]).toEqual(["connecting"]);
  await say(true, { uploadError: new Error("connection reset") });
  expect(engine.status.get()).toMatchObject({ state: "error", reason: "checkpoint" });
});

// simulation/found/a-file-is-never-sent.json
test("a file added while the only queued change goes out is sent", async () => {
  const { store } = await openTestStore();
  const core = createFakeCore();
  const doc = await createDoc(store, { workspaceId: "ws-1", title: "Doc" });
  const now = new Date().toISOString();
  await store.ports.db.write((tx) =>
    tx.attachments!.insert({
      id: "file-1",
      workspaceId: "ws-1",
      documentId: doc.id,
      filename: "note.txt",
      contentType: "text/plain",
      size: 1,
      sha256: "abc",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user-1",
      updatedBy: "user-1",
    }),
  );
  await store.uploads.set("file-1", "uploaded");
  // The counts as the store says them, a moment after the fact.
  const status = createObservable({ ...storeStatus, pendingOperations: 1 });
  const sync = createHostedSync({
    store: { ...store, status } as unknown as Store,
    api: createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    }),
    session: createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    }),
    blob: { get: async () => new Uint8Array(1), put: async () => {}, delete: async () => {} },
    put: async () => {},
    powersync: false,
  });
  stops.push(() => sync.stop());
  await sync.start();
  status.set({ ...status.get(), conflicts: 1 });
  await waitFor(async () => (await store.oplog.list()).length === 0);
  await sync.flush();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await store.uploads.set("file-1", "local");
  status.set({ ...storeStatus, pendingUploads: 1 });
  await waitFor(async () => (await store.uploads.get("file-1"))?.state === "uploaded");
});

// simulation/found/a-change-waits-when-one-was-just-sent.json
test("a change made as another is sent goes out, though as many wait as before", async () => {
  const { store } = await openTestStore();
  const status = createObservable({ ...storeStatus, pendingOperations: 1 });
  const { core, sync } = await engine({ ...store, status } as unknown as Store);
  await sync.start();
  for (const count of [1, 2, 3]) {
    await createDoc(store, { workspaceId: "ws-1", title: `Page ${count}` });
    await waitFor(() => core.applied.length === count, { what: `change ${count}` });
    await waitFor(() => store.oplog.isEmpty());
  }
});

test("a file added as another is sent goes out, though as many wait as before", async () => {
  const { store } = await openTestStore();
  const core = createFakeCore();
  const doc = await createDoc(store, { workspaceId: "ws-1", title: "Doc" });
  const now = new Date().toISOString();
  await store.ports.db.write((tx) =>
    tx.attachments!.insert({
      id: "file-1",
      workspaceId: "ws-1",
      documentId: doc.id,
      filename: "note.txt",
      contentType: "text/plain",
      size: 1,
      sha256: "abc",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user-1",
      updatedBy: "user-1",
    }),
  );
  await store.uploads.set("file-1", "uploaded");
  // The counts as the store says them, a moment after the fact.
  const status = createObservable({ ...storeStatus, pendingOperations: 1 });
  const sync = createHostedSync({
    store: { ...store, status } as unknown as Store,
    api: createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    }),
    session: createObservable<SessionState>({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    }),
    blob: { get: async () => new Uint8Array(1), put: async () => {}, delete: async () => {} },
    put: async () => {},
    powersync: false,
  });
  stops.push(() => sync.stop());
  await sync.start();
  await sync.flush();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await store.uploads.set("file-1", "local");
  await waitFor(async () => (await store.uploads.get("file-1"))?.state === "uploaded");
});
