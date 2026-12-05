import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Actor } from "@lydie/contract";
import { createRuntime, createSnapshotVersions } from "@lydie/runtime";
import type { VersionRecord } from "@lydie/runtime";

import { openNodeStore } from "./node.ts";
import type { Store } from "./store.ts";

const WS = "ws1";
const user: Actor = { type: "user", id: "u1" };
const agent: Actor = { type: "agent", app: "claude", id: "a1", onBehalfOf: "u1" };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "lydie-store-versions-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "db.sqlite");
}

// One read worker behaves like the browser, where every read shares one connection: a version
// read made while the runtime holds a transaction would wait for it forever.
async function open(path = tempPath()): Promise<Store> {
  const store = await openNodeStore({ path, readWorkers: 1 });
  cleanups.push(() => store.close());
  return store;
}

function within<T>(promise: Promise<T>, what: string, ms = 3000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} did not finish`)), ms),
    ),
  ]);
}

function setup(store: Store, options: { keep?: number; days?: number } = {}) {
  let tick = Date.parse("2026-11-12T10:00:00.000Z");
  const clock = { now: () => new Date((tick += 1000)) };
  const versions = createSnapshotVersions(store.versions, options);
  const runtime = createRuntime({ ...store.ports, versions, actor: user, clock });
  return { runtime, ops: runtime.ops, wait: (ms: number) => (tick += ms) };
}

const count = async (store: Store, documentId?: string) =>
  (
    await store.db.getAll(
      documentId
        ? "SELECT id FROM document_versions WHERE document_id = ?"
        : "SELECT id FROM document_versions",
      documentId ? [documentId] : [],
    )
  ).length;

describe("version history in the database", () => {
  it("lists, opens and restores versions of a workspace without a folder", async () => {
    const store = await open();
    const { runtime, ops } = setup(store);
    const doc = await ops.doc.create({ workspaceId: WS, title: "A", markdown: "first [[B]]" });
    await runtime.as(agent).doc.updateBody({ id: doc.id, markdown: "second" });

    const { versions } = await within(ops.doc.listVersions({ id: doc.id }), "doc.listVersions");
    expect(versions.map((v) => [v.kind, v.authors])).toEqual([
      ["auto", ["agent:claude:a1:u1"]],
      ["auto", ["u1"]],
    ]);
    const first = versions[1]!;
    const got = await within(
      ops.doc.getVersion({ id: doc.id, versionId: first.id }),
      "doc.getVersion",
    );
    expect(got.markdown).toBe("first [[B]]");

    const restored = await within(
      ops.doc.restoreVersion({ id: doc.id, versionId: first.id }),
      "doc.restoreVersion",
    );
    expect(restored.previousVersionId).toBe(versions[0]!.id);
    expect((await store.getDoc(doc.id))?.body?.markdown).toBe("first [[B]]");
    const after = await ops.doc.listVersions({ id: doc.id });
    expect(after.versions[0]).toMatchObject({ kind: "restore", restoredFrom: first.id });

    expect(await within(runtime.history.undo(), "undo")).toBe(true);
    expect((await store.getDoc(doc.id))?.body?.markdown).toBe("second");
  });

  it("keeps versions across a restart", async () => {
    const path = tempPath();
    const first = await openNodeStore({ path });
    const { ops } = setup(first);
    const doc = await ops.doc.create({ workspaceId: WS, title: "A", markdown: "kept" });
    await first.close();

    const store = await open(path);
    const { ops: again } = setup(store);
    const { versions } = await again.doc.listVersions({ id: doc.id });
    expect(versions).toHaveLength(1);
    expect((await again.doc.getVersion({ id: doc.id, versionId: versions[0]!.id })).markdown).toBe(
      "kept",
    );
  });

  it("prunes old versions and their text", async () => {
    const store = await open();
    const { ops, wait } = setup(store, { keep: 3, days: 0 });
    const doc = await ops.doc.create({ workspaceId: WS, title: "A", markdown: "v0" });
    for (let i = 1; i <= 6; i++) {
      wait(11 * 60_000);
      await ops.doc.updateBody({ id: doc.id, markdown: `v${i}` });
    }
    const { versions } = await ops.doc.listVersions({ id: doc.id });
    const texts = await Promise.all(
      versions.map(
        async (v) => (await ops.doc.getVersion({ id: doc.id, versionId: v.id })).markdown,
      ),
    );
    expect(texts).toEqual(["v6", "v5", "v4"]);
    expect(await count(store, doc.id)).toBe(3);
  });

  it("forgets a document's versions when it is purged", async () => {
    const store = await open();
    const { ops } = setup(store);
    const gone = await ops.doc.create({ workspaceId: WS, title: "Gone", markdown: "bye" });
    const kept = await ops.doc.create({ workspaceId: WS, title: "Kept", markdown: "hi" });
    await ops.doc.delete({ id: gone.id });
    expect(await count(store, gone.id)).toBe(1);
    await ops.doc.purge({ id: gone.id });
    expect(await count(store, gone.id)).toBe(0);
    expect(await count(store, kept.id)).toBe(1);
  });

  it("keeps the order versions were saved in, and writes only what changed", async () => {
    const store = await open();
    const record = (id: string, minute: number): VersionRecord => ({
      id,
      documentId: "d",
      kind: "auto",
      authors: ["u1"],
      restoredFrom: null,
      sizeBytes: 1,
      createdAt: `2026-11-12T10:0${minute}:00.000Z`,
      startedAt: `2026-11-12T10:0${minute}:00.000Z`,
      contentKey: id,
    });
    const [a, b, c] = [record("a", 1), record("b", 2), record("c", 3)];
    await store.versions.save("d", [a, b], { a: "A", b: "B" });
    await store.versions.save("d", [b, c], { c: "C" });
    expect((await store.versions.list("d")).map((r) => r.id)).toEqual(["b", "c"]);
    expect(await store.versions.read("d", "a")).toBeNull();
    expect(await store.versions.read("d", "b")).toBe("B");

    // A change to the newest version's record and text rewrites that row only.
    const before = await store.db.getAll<{ id: string; ord: number }>(
      "SELECT id, ord FROM document_versions ORDER BY ord",
    );
    const head = { ...c, sizeBytes: 2, contentKey: "c2" };
    await store.versions.save("d", [b, head], { c: "CC" });
    expect(await store.db.getAll("SELECT id, ord FROM document_versions ORDER BY ord")).toEqual(
      before,
    );
    expect(await store.versions.list("d")).toEqual([b, head]);
    expect(await store.versions.read("d", "c")).toBe("CC");

    // Reordered by the caller: the stored order follows.
    await store.versions.save("d", [head, b], {});
    expect((await store.versions.list("d")).map((r) => r.id)).toEqual(["c", "b"]);

    await store.versions.save("d", [], {});
    expect(await count(store)).toBe(0);
  });
});
