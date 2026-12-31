// One suite, two backends: the in-process one and the remote one over a ServiceChannel. Passing
// both proves the renderer behaves the same whether the database is local or in another process.
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { createLocalServiceChannel } from "@lydie/platform";
import type { DatabaseViewItem, LiveHandle, LiveState } from "@lydie/plugin-api";
import { createRuntime } from "@lydie/runtime";
import type { Exports } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { createEventHub } from "./local.ts";
import { createLocalBackend, createRemoteBackend } from "./page.ts";
import { handledOperations } from "./registry.ts";
import { applyLiveEvent } from "./remote.ts";
import { encodeRows, serveBackend } from "./serve.ts";
import { backendService } from "./service.ts";

const WS = "01973200-0000-0000-0000-000000000000";
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  await removeTempDatabases();
});

type StatusOverride = NonNullable<Parameters<typeof createLocalBackend>[0]["status"]>;

async function openLocal(
  extra: {
    status?: StatusOverride;
    resolveRemoteUrl?: (id: string) => Promise<string | null>;
    remoteSearch?: Parameters<typeof createLocalBackend>[0]["remoteSearch"];
    exports?: Exports;
    info?: Parameters<typeof createLocalBackend>[0]["info"];
    onStore?: (store: Store) => void;
  } = {},
) {
  const { exports, onStore, ...backendExtra } = extra;
  const store = await openNodeStore({ path: tempDatabase() });
  onStore?.(store);
  await store.workspaces.put({ id: WS, name: "Test" });
  const hub = createEventHub();
  const { blob } = createMemoryPorts();
  const runtime = createRuntime({
    registry: handledOperations(),
    ...store.ports,
    blob,
    events: hub.port,
    actor: { type: "user", id: "u1" },
    ...(exports ? { exports } : {}),
  });
  const backend = createLocalBackend({
    store,
    runtime,
    blob,
    events: hub,
    info: { workspaceId: WS, persistent: true },
    lingerMs: 0,
    ...backendExtra,
  });
  cleanup.push(async () => {
    await backend.close();
    await store.close();
  });
  return backend;
}

async function openRemote(extra: Parameters<typeof openLocal>[0] = {}) {
  const local = await openLocal(extra);
  const channel = createLocalServiceChannel();
  channel.register(backendService, serveBackend(local));
  const remote = await createRemoteBackend(channel, { lingerMs: 0 });
  cleanup.push(() => remote.close());
  return remote;
}

function waitFor<T>(
  handle: LiveHandle<T>,
  predicate: (state: LiveState<T>) => boolean,
  timeoutMs = 3000,
): Promise<LiveState<T>> {
  return new Promise((resolve, reject) => {
    let off = () => {};
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Timed out; last state: ${JSON.stringify(handle.getSnapshot())}`));
    }, timeoutMs);
    const check = () => {
      const state = handle.getSnapshot();
      if (state.isLoading || !predicate(state)) return;
      clearTimeout(timer);
      queueMicrotask(off);
      resolve(state);
    };
    off = handle.subscribe(check);
    check();
  });
}

// Holds back the result of the next read `store` makes with SQL that `matches`, once it has read.
function holdNextRead(store: Store, matches: (sql: string) => boolean) {
  const { promise: hasRead, resolve: read } = Promise.withResolvers<void>();
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const getAll = store.db.getAll.bind(store.db);
  let armed = true;
  spyOn(store.db, "getAll").mockImplementation((async (sql: string, params?: unknown[]) => {
    const hold = armed && matches(sql);
    if (hold) armed = false;
    const rows = await getAll(sql, params);
    if (hold) {
      read();
      await released;
    }
    return rows;
  }) as typeof store.db.getAll);
  return { hasRead, release };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}

for (const [kind, open] of [
  ["local", openLocal],
  ["remote", openRemote],
] as const) {
  describe(`${kind} backend`, () => {
    test("the workspace's row follows a rename", async () => {
      const backend = await open();
      const handle = backend.live("workspace.get", { workspaceId: WS });
      await waitFor(handle, (s) => s.data[0]?.name === "Test");
      await backend.ops.workspace.rename({ workspaceId: WS, name: "Work" });
      const renamed = await waitFor(handle, (s) => s.data[0]?.name === "Work");
      expect(renamed.data).toEqual([{ id: WS, name: "Work", image: null, slug: null }]);
    });

    test("operations and typed errors", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Hello" });
      expect(doc.title).toBe("Hello");
      const got = await backend.ops.doc.get({ id: doc.id });
      expect(got.document.id).toBe(doc.id);
      const error = (await rejection(
        backend.ops.doc.get({ id: "0197ffff-ffff-ffff-ffff-ffffffffffff" }),
      )) as { code?: string; name?: string };
      expect(error.code).toBe("not_found");
      expect(error.name).toBe("LydieError");
    });

    test("live children: updates on change, keeps unchanged rows identical", async () => {
      const backend = await open();
      const a = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
      await backend.ops.doc.create({ workspaceId: WS, title: "B" });
      const handle = backend.live("doc.children", { workspaceId: WS, parentId: null });
      expect(backend.live("doc.children", { parentId: null, workspaceId: WS })).toBe(handle);
      const keep = handle.subscribe(() => {});
      cleanup.push(async () => keep());
      const first = await waitFor(handle, (s) => s.data.length === 2);
      await backend.ops.doc.rename({ id: a.id, title: "A2" });
      const second = await waitFor(handle, (s) => s.data.some((d) => d.title === "A2"));
      const b1 = first.data.find((d) => d.title === "B");
      const b2 = second.data.find((d) => d.title === "B");
      expect(b2).toBe(b1!);
      expect(second.data.find((d) => d.title === "A2")).not.toBe(
        first.data.find((d) => d.title === "A")!,
      );
    });

    test("create, rename, move and trash paint before the write lands; a failure rolls back", async () => {
      const backend = await open();
      const a = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
      const handle = backend.live("doc.children", { workspaceId: WS, parentId: null });
      const keep = handle.subscribe(() => {});
      cleanup.push(async () => keep());
      await waitFor(handle, (s) => s.data.length === 1);
      const under = await backend.ops.doc.create({
        workspaceId: WS,
        title: "In A",
        parentId: a.id,
      });
      const above = backend.live("doc.ancestors", { id: under.id });
      const keepAbove = above.subscribe(() => {});
      cleanup.push(async () => keepAbove());
      await waitFor(above, (s) => s.data[0]?.title === "A");
      // Shown before the operation settles (remote: after the frame-batched notification).
      // A short wait that proves no duplicate row shows up afterwards.
      const flush = () => new Promise((r) => setTimeout(r, 0));
      let landed = false;
      const created = backend.ops.doc
        .create({ workspaceId: WS, title: "B" })
        .then((doc) => ((landed = true), doc));
      await Promise.resolve();
      await Promise.resolve();
      if (kind === "remote") await new Promise((r) => queueMicrotask(() => r(null)));
      const titles = () => handle.getSnapshot().data.map((d) => d.title);
      expect(landed).toBe(false);
      expect(titles()).toEqual(["A", "B"]);
      const b = await created;
      // The optimistic row is the real one (same client-minted id), not a duplicate.
      await waitFor(handle, (s) => s.data.length === 2 && s.data[1]!.id === b.id);
      await flush();
      expect(titles()).toEqual(["A", "B"]);
      const renamed = backend.ops.doc.rename({ id: a.id, title: "A!" });
      // Synchronously patched; the remote backend paints on the round trip instead.
      if (kind === "local") expect(titles()).toEqual(["A!", "B"]);
      if (kind === "local") expect(above.getSnapshot().data[0]?.title).toBe("A!");
      await renamed;
      await waitFor(handle, (s) => s.data[0]?.title === "A!");
      await waitFor(above, (s) => s.data[0]?.title === "A!");
      const moved = backend.ops.doc.move({ id: b.id, parentId: null, beforeId: a.id });
      if (kind === "local") expect(titles()).toEqual(["B", "A!"]);
      await moved;
      await waitFor(handle, (s) => s.data[0]?.title === "B");
      const trashed = backend.ops.doc.delete({ id: a.id });
      await Promise.resolve();
      if (kind === "remote") await new Promise((r) => queueMicrotask(() => r(null)));
      expect(titles()).toEqual(["B"]);
      await trashed;
      await waitFor(handle, (s) => s.data.length === 1);
      // A rename that fails is undone on screen.
      expect(await rejection(backend.ops.doc.rename({ id: b.id, title: "" }))).toBeDefined();
      await waitFor(handle, (s) => s.data[0]?.title === "B");
    });

    test("a new page stays listed when a read from before it was written arrives after", async () => {
      let store!: Store;
      const backend = await open({ onStore: (opened) => (store = opened) });
      const a = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
      const params = { workspaceId: WS, parentId: null };
      const handle = backend.live("doc.children", params);
      const seen: string[][] = [];
      const keep = handle.subscribe(() =>
        seen.push(handle.getSnapshot().data.map((row) => row.title)),
      );
      cleanup.push(async () => keep());
      await waitFor(handle, (s) => s.data.length === 1);

      // A page inside A changes A's row (its count), so the level is read again.
      const { sql } = queries.children(WS, null);
      const { hasRead, release } = holdNextRead(store, (ran) => ran === sql);
      await backend.ops.doc.create({ workspaceId: WS, title: "In A", parentId: a.id });
      await hasRead;
      await backend.ops.doc.create({ workspaceId: WS, title: "B" });
      await waitFor(handle, (s) => s.data.length === 2);
      seen.length = 0;
      release();

      // Until the row shown is the stored one, not the one painted before the write.
      const stored = JSON.stringify(await backend.query("doc.children", params));
      await waitFor(handle, (s) => JSON.stringify(s.data) === stored);
      expect(seen.filter((titles) => !titles.includes("B"))).toEqual([]);
    });

    test("the undo label names a change from the moment it paints (LYD-259)", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "A" }, { scope: "l" });
      await waitUntil(() => backend.history.state("l").canUndo);
      const labels: (string | null)[] = [];
      const off = backend.history.subscribe((scope) => {
        if (scope === "l") labels.push(backend.history.state("l").undoLabel);
      });
      // Shown before the rename is written (its optimistic paint is already on screen).
      const renaming = backend.ops.doc.rename(
        { id: doc.id, title: "B" },
        { scope: "l", label: "Rename it" },
      );
      expect(backend.history.state("l").undoLabel).toBe("Rename it");
      expect(backend.history.state("l")).toBe(backend.history.state("l"));
      await renaming;
      await waitUntil(() => backend.history.state("l").undoLabel === "Rename it");
      // Proves no older label arrives late; nothing to wait for.
      await new Promise((r) => setTimeout(r, 20));
      // Never the older step once the change was shown.
      expect(labels.slice(labels.indexOf("Rename it"))).not.toContain(null);
      expect(labels.slice(labels.indexOf("Rename it")).every((l) => l === "Rename it")).toBe(true);
      // A failed change gives the label back.
      await rejection(
        backend.ops.doc.rename({ id: doc.id, title: "" }, { scope: "l", label: "Bad" }),
      );
      await waitUntil(() => backend.history.state("l").undoLabel === "Rename it");
      // history: false records nothing, so it shows nothing.
      const silent = backend.ops.doc.rename(
        { id: doc.id, title: "C" },
        { scope: "l", history: false },
      );
      expect(backend.history.state("l").undoLabel).toBe("Rename it");
      await silent;
      off();
    });

    test("history per scope: undo and redo", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create(
        { workspaceId: WS, title: "One" },
        { scope: "tab1" },
      );
      await backend.ops.doc.rename({ id: doc.id, title: "Two" }, { scope: "tab1" });
      const seen: string[] = [];
      const off = backend.history.subscribe((scope) => seen.push(scope));
      backend.history.state("tab1");
      await waitUntil(() => backend.history.canUndo("tab1"));
      expect(backend.history.canUndo("other")).toBe(false);
      expect(await backend.history.undo("tab1")).toBe(true);
      expect((await backend.ops.doc.get({ id: doc.id })).document.title).toBe("One");
      await waitUntil(() => backend.history.canRedo("tab1"));
      expect(await backend.history.redo("tab1")).toBe(true);
      expect((await backend.ops.doc.get({ id: doc.id })).document.title).toBe("Two");
      off();
      expect(seen).toContain("tab1");
    });

    test("undo right after an operation undoes that operation", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "One" }, { scope: "q" });
      await backend.ops.doc.rename({ id: doc.id, title: "Two" }, { scope: "q", coalesce: "t" });
      // Not awaited: Cmd+Z pressed while the rename is still being written.
      const renaming = backend.ops.doc.rename({ id: doc.id, title: "Three" }, { scope: "q" });
      await backend.history.undo("q");
      await renaming;
      expect((await backend.ops.doc.get({ id: doc.id })).document.title).toBe("Two");
    });

    test("undo right after a transaction undoes that transaction", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "One" }, { scope: "qt" });
      const renaming = backend.transaction(
        "Rename twice",
        async (tx) => {
          await tx.doc.rename({ id: doc.id, title: "Two" });
          await tx.doc.rename({ id: doc.id, title: "Three" });
        },
        { scope: "qt" },
      );
      expect(backend.history.state("qt").undoLabel).toBe("Rename twice");
      await backend.history.undo("qt");
      await renaming;
      expect((await backend.ops.doc.get({ id: doc.id })).document.title).toBe("One");
    });

    test("history: false keeps body saves off the undo stack", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Doc" }, { scope: "s" });
      await backend.history.undo("s");
      await waitUntil(() => !backend.history.canUndo("s"));
      await backend.ops.doc.restore({ id: doc.id }, { history: false });
      await backend.ops.doc.updateBody({ id: doc.id, markdown: "hi" }, { history: false });
      // Proves no undo step is recorded late; nothing to wait for.
      await new Promise((r) => setTimeout(r, 20));
      expect(backend.history.canUndo("s")).toBe(false);
    });

    test("transaction: one undo step; failure rolls back", async () => {
      const backend = await open();
      const id = await backend.transaction(
        "Two docs",
        async (ops) => {
          const parent = await ops.doc.create({ workspaceId: WS, title: "P" });
          await ops.doc.create({ workspaceId: WS, title: "C", parentId: parent.id });
          return parent.id;
        },
        { scope: "t" },
      );
      const children = backend.live("doc.children", { workspaceId: WS, parentId: id });
      await waitFor(children, (s) => s.data.length === 1);
      await waitUntil(() => backend.history.canUndo("t"));
      await rejection(
        backend.transaction("Fails", async (ops) => {
          await ops.doc.create({ workspaceId: WS, title: "Never" });
          throw new Error("stop");
        }),
      );
      const top = await waitFor(
        backend.live("doc.children", { workspaceId: WS, parentId: null }),
        () => true,
      );
      expect(top.data.map((d) => d.title)).toEqual(["P"]);
    });

    test("live trash list follows delete and restore", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Gone" });
      const trash = backend.live("trash.list", { workspaceId: WS });
      await waitFor(trash, (s) => s.data.length === 0);
      await backend.ops.doc.delete({ id: doc.id });
      await waitFor(trash, (s) => s.data.length === 1);
      await backend.ops.doc.restore({ id: doc.id });
      await waitFor(trash, (s) => s.data.length === 0);
    });

    test("doc.get with body and full-text search", async () => {
      const backend = await open();
      const doc = await backend.ops.doc.create({
        workspaceId: WS,
        title: "Notes",
        markdown: "The quick brown fox",
      });
      const got = await waitFor(backend.live("doc.get", { id: doc.id, includeBody: true }), (s) =>
        Boolean(s.data[0]?.body),
      );
      expect(got.data[0]!.body!.markdown).toContain("quick brown");
      const hits = await waitFor(
        backend.live("doc.search", { workspaceId: WS, text: "brown" }),
        (s) => s.data.length === 1,
      );
      expect(hits.data[0]!.id).toBe(doc.id);
      const once = await backend.query("doc.search", { workspaceId: WS, text: "qui" });
      expect(once.map((h) => h.id)).toEqual([doc.id]);
      expect(await backend.query("trash.list", { workspaceId: WS })).toEqual([]);
    });

    test("layouts", async () => {
      const backend = await open();
      await backend.layouts.save("main", { hello: 1 });
      expect(await backend.layouts.load("main")).toEqual({ hello: 1 });
    });

    test("workspace.export reports its progress", async () => {
      let bytes = 0;
      const backend = await open({
        exports: {
          async save({ data }) {
            bytes = (await new Response(data).arrayBuffer()).byteLength;
            return { url: "file:///tmp/export.zip", expiresAt: null };
          },
        },
      });
      const parent = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
      await backend.ops.doc.create({ workspaceId: WS, title: "B", parentId: parent.id });
      const seen: { done: number; total: number }[] = [];
      const result = await backend.execute(
        "workspace.export",
        { workspaceId: WS },
        { onProgress: (progress) => seen.push(progress) },
      );
      expect(result.url).toBe("file:///tmp/export.zip");
      expect(bytes).toBeGreaterThan(0);
      expect(seen).toEqual([
        { done: 1, total: 2 },
        { done: 2, total: 2 },
      ]);
    });

    test("attachments: add and read back", async () => {
      const backend = await open();
      const attachment = await backend.attachments.add({
        workspaceId: WS,
        filename: "a.txt",
        contentType: "text/plain",
        data: new TextEncoder().encode("bytes"),
      });
      const url = await backend.attachments.url(attachment.id);
      expect(url).toStartWith("blob:");
      URL.revokeObjectURL(url!);
      expect(await backend.attachments.url("0197ffff-ffff-ffff-ffff-ffffffffffff")).toBeNull();
    });

    test("doc.links: links as written, resolved live", async () => {
      const backend = await open();
      const source = await backend.ops.doc.create({
        workspaceId: WS,
        title: "Source",
        markdown: "See [[Target#Part]] and [[Missing]].\n",
      });
      const handle = backend.live("doc.links", { id: source.id });
      const keep = handle.subscribe(() => {});
      cleanup.push(async () => keep());
      const first = await waitFor(handle, (s) => s.data.length === 2);
      expect(first.data.map((l) => [l.targetRef, l.targetHeading, l.target])).toEqual([
        ["Target", "Part", null],
        ["Missing", null, null],
      ]);
      // Creating the target resolves the dangling link.
      const target = await backend.ops.doc.create({ workspaceId: WS, title: "Target" });
      const second = await waitFor(handle, (s) => s.data[0]?.target?.id === target.id);
      expect(second.data[1]!.target).toBeNull();
      expect((await backend.query("doc.links", { id: source.id }))[0]!.target?.title).toBe(
        "Target",
      );
    });

    test("doc.recent: most recently changed first, live", async () => {
      const backend = await open();
      const first = await backend.ops.doc.create({ workspaceId: WS, title: "First" });
      const second = await backend.ops.doc.create({ workspaceId: WS, title: "Second" });
      const handle = backend.live("doc.recent", { workspaceId: WS, limit: 1 });
      const keep = handle.subscribe(() => {});
      cleanup.push(async () => keep());
      await waitFor(handle, (s) => s.data[0]?.id === second.id);
      await backend.ops.doc.rename({ id: first.id, title: "First again" });
      const after = await waitFor(handle, (s) => s.data[0]?.id === first.id);
      expect(after.data.map((d) => d.title)).toEqual(["First again"]);
    });

    test("databases: live definition, list and view; value edits paint optimistically", async () => {
      const backend = await open();
      const created = await backend.ops.database.create({ workspaceId: WS, title: "Tasks" });
      const id = created.database.id;
      const status = await backend.ops.database.addProperty({
        databaseId: id,
        name: "Status",
        type: "select",
        config: { options: [{ name: "Todo" }, { name: "Done" }] },
      });
      const a = await backend.ops.database.createRow({ databaseId: id, title: "A" });
      await backend.ops.database.createRow({ databaseId: id, title: "B" });

      const definition = backend.live("database.get", { id });
      const offDefinition = definition.subscribe(() => {});
      cleanup.push(async () => offDefinition());
      const def = await waitFor(definition, (s) => s.data[0]?.properties.length === 2);
      expect(def.data[0]!.views).toHaveLength(1);
      expect((await backend.query("database.get", { id }))[0]!.database.id).toBe(id);
      const page = await backend.ops.doc.create({ workspaceId: WS, title: "Plain" });
      expect(await backend.query("database.get", { id: page.id })).toEqual([]);

      const list = await backend.query("database.list", { workspaceId: WS });
      expect(list.map((d) => d.title)).toEqual(["Tasks"]);

      const view = backend.live("database.view", { databaseId: id });
      const offView = view.subscribe(() => {});
      cleanup.push(async () => offView());
      const first = await waitFor(view, (s) => s.data.filter((i) => i.kind === "row").length === 2);
      const meta = first.data.find((i) => i.kind === "meta");
      expect(meta && meta.kind === "meta" ? meta.total : -1).toBe(2);
      const rowB = first.data.find((i) => i.kind === "row" && i.row.title === "B");

      const set = backend.ops.database.setValues({
        databaseId: id,
        rowIds: [a.id],
        set: { [status.id]: "Done" },
      });
      const valueOf = (s: LiveState<(typeof first.data)[number]>) => {
        const item = s.data.find((i) => i.kind === "row" && i.row.id === a.id);
        return item?.kind === "row" ? item.row.properties.Status : undefined;
      };
      if (kind === "local") expect(valueOf(view.getSnapshot())).toBe("Done");
      await set;
      const after = await waitFor(view, (s) => valueOf(s) === "Done");
      // The untouched row keeps its identity.
      expect(after.data.find((i) => i.kind === "row" && i.row.title === "B")).toBe(rowB!);

      const once = await backend.query("database.view", { databaseId: id });
      expect(once.filter((i) => i.kind === "row")).toHaveLength(2);
    });
  });
}

describe("hosted seams", () => {
  for (const [kind, open] of [
    ["local", openLocal],
    ["remote", openRemote],
  ] as const) {
    test(`${kind}: status override, rejected changes and remote attachment URLs`, async () => {
      let status = {
        sync: "auth-expired" as const,
        pendingOperations: 2,
        pendingUploads: 0,
        conflicts: 0,
        lastSyncedAt: null,
        error: null,
        rejected: [
          {
            operationId: "op1",
            operation: "doc.rename",
            reason: { code: "forbidden", message: "No access" },
            rejectedAt: "2026-11-13T00:00:00.000Z",
          },
        ],
      };
      const listeners = new Set<() => void>();
      const dismissed: (readonly string[] | undefined)[] = [];
      const backend = await open({
        status: {
          get: () => status,
          subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          dismissRejected: (ids) => {
            dismissed.push(ids);
            status = { ...status, rejected: [] };
            for (const listener of listeners) listener();
          },
        },
        resolveRemoteUrl: async (id) => `https://files.example/${id}`,
      });
      expect(backend.status.get().sync).toBe("auth-expired");
      expect(backend.status.get().rejected).toHaveLength(1);
      backend.status.dismissRejected?.(["op1"]);
      await waitUntil(() => (backend.status.get().rejected?.length ?? 0) === 0);
      expect(dismissed).toEqual([["op1"]]);
      const attachment = await backend.ops.attachment.create({
        workspaceId: WS,
        filename: "remote.png",
        contentType: "image/png",
        size: 3,
        sha256: "0".repeat(64),
      });
      expect(await backend.attachments.url(attachment.id)).toBe(
        `https://files.example/${attachment.id}`,
      );
    });
  }
});

test("in a cloud workspace, me is the signed-in account", async () => {
  const backend = await openRemote({
    info: { mode: "synced", workspaceId: WS, persistent: true, userId: "u1" },
  });
  const { database } = await backend.ops.database.create({ workspaceId: WS, title: "Tasks" });
  const databaseId = database.id;
  const owner = await backend.ops.database.addProperty({
    databaseId,
    name: "Owner",
    type: "person",
  });
  for (const user of ["u1", "u2"])
    await backend.ops.database.createRow({
      databaseId,
      title: `Of ${user}`,
      values: { [owner.id]: [user] },
    });
  const params = {
    databaseId,
    view: {
      config: {
        filter: {
          type: "condition" as const,
          propertyId: owner.id,
          op: "contains" as const,
          value: { me: true as const },
        },
      },
    },
  };
  const titles = (items: readonly DatabaseViewItem[]) =>
    items.flatMap((i) => (i.kind === "row" ? [i.row.title] : []));
  const live = await waitFor(backend.live("database.view", params), () => true);
  expect(titles(live.data)).toEqual(["Of u1"]);
  expect(titles(await backend.query("database.view", params))).toEqual(["Of u1"]);
  expect(backend.info.userId).toBe("u1");
});

describe("hosted search", () => {
  const hit = (id: string, title: string) => ({
    id,
    title,
    snippet: `… the <mark>brown</mark> fox …`,
    score: -0.5,
  });

  for (const [kind, open] of [
    ["local", openLocal],
    ["remote", openRemote],
  ] as const) {
    test(`${kind}: the server finds pages whose text is not on this device`, async () => {
      const asked: unknown[] = [];
      let server: ReturnType<typeof hit>[] = [];
      const backend = await open({
        remoteSearch: async (input) => {
          asked.push(input);
          return server;
        },
      });
      const here = await backend.ops.doc.create({
        workspaceId: WS,
        title: "Here",
        markdown: "The quick brown fox",
      });
      // Only titles: as a page in a cloud workspace that was never opened on this device.
      const elsewhere = await backend.ops.doc.create({ workspaceId: WS, title: "Plans" });
      const trashed = await backend.ops.doc.create({ workspaceId: WS, title: "Old" });
      await backend.ops.doc.delete({ id: trashed.id });
      server = [
        hit(elsewhere.id, "Plans (an older title)"),
        hit(here.id, "Here"),
        hit(trashed.id, "Old"),
        hit("01973200-0000-0000-0000-0000000000ff", "Not synced down yet"),
      ];

      const live = await waitFor(
        backend.live("doc.search", { workspaceId: WS, text: " brown " }),
        (s) => s.data.length === 2,
      );
      expect(live.data.map((h) => [h.id, h.title])).toEqual([
        [here.id, "Here"],
        [elsewhere.id, "Plans"],
      ]);
      const once = await backend.query("doc.search", { workspaceId: WS, text: "brown", limit: 5 });
      expect(once.map((h) => h.id)).toEqual([here.id, elsewhere.id]);
      expect(asked).toEqual([
        { workspaceId: WS, query: "brown", limit: 20 },
        { workspaceId: WS, query: "brown", limit: 5 },
      ]);
    });

    test(`${kind}: a short search keeps titles before texts`, async () => {
      const backend = await open({ remoteSearch: async () => [] });
      for (const title of ["Note 0", "Note 1"])
        await backend.ops.doc.create({ workspaceId: WS, title, markdown: "about ai" });
      for (const title of ["AI strategy", "AI"])
        await backend.ops.doc.create({ workspaceId: WS, title });
      const once = await backend.query("doc.search", { workspaceId: WS, text: "ai" });
      expect(once.map((h) => h.title)).toEqual(["AI", "AI strategy", "Note 1", "Note 0"]);
    });

    test(`${kind}: the server's match comes before a title that only looks like the query`, async () => {
      let server: ReturnType<typeof hit>[] = [];
      const backend = await open({ remoteSearch: async () => server });
      await backend.ops.doc.create({ workspaceId: WS, title: "Browne" });
      const elsewhere = await backend.ops.doc.create({ workspaceId: WS, title: "Plans" });
      server = [hit(elsewhere.id, "Plans")];
      const once = await backend.query("doc.search", { workspaceId: WS, text: "browni" });
      expect(once.map((h) => h.title)).toEqual(["Plans", "Browne"]);
    });

    test(`${kind}: offline, search shows what this device has`, async () => {
      const backend = await open({
        remoteSearch: async () => {
          throw new Error("offline");
        },
      });
      const here = await backend.ops.doc.create({
        workspaceId: WS,
        title: "Here",
        markdown: "The quick brown fox",
      });
      const live = await waitFor(
        backend.live("doc.search", { workspaceId: WS, text: "brown" }),
        (s) => s.data.length === 1,
      );
      expect(live.data[0]!.id).toBe(here.id);
      const once = await backend.query("doc.search", { workspaceId: WS, text: "brown" });
      expect(once.map((h) => h.id)).toEqual([here.id]);
    });
  }
});

describe("wire encoding", () => {
  test("encodeRows reuses runs and applyLiveEvent keeps identity", () => {
    const a = { id: "a" };
    const b = { id: "b" };
    const c = { id: "c" };
    const d = { id: "d" };
    const previous = [a, b, c];
    const next = [a, b, d, c];
    const rows = encodeRows(previous, next);
    expect(rows).toEqual([[0, 2], { v: d }, [2, 1]]);
    const state = applyLiveEvent(
      { data: previous, isLoading: false, error: undefined },
      { t: "diff", rows, isLoading: false },
    );
    expect(state.data[0]).toBe(a);
    expect(state.data[3]).toBe(c);
    expect(state.data[2]).toEqual(d);
    const same = { data: previous, isLoading: false, error: undefined };
    expect(
      applyLiveEvent(same, { t: "diff", rows: encodeRows(previous, previous), isLoading: false }),
    ).toBe(same);
  });
});

async function waitUntil(predicate: () => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
