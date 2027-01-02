import { describe, expect, test } from "bun:test";

import type { AppliedOperation } from "@lydie/contract";

import { createFakeCore, makeOp, memoryOplog } from "../test/fake-core.ts";
import type { FakeCore } from "../test/fake-core.ts";
import { createApiClient, isApiError } from "./http.ts";
import type { ApiError } from "./http.ts";
import { createUploader } from "./upload.ts";
import type { RejectedChange, UploadWarning } from "./upload.ts";

const fast = { baseMs: 1, maxMs: 2, jitter: false };

function setup(count: number, token: { value: string | null } = { value: "token-1" }) {
  const core = createFakeCore();
  let unauthorized = 0;
  const api = createApiClient({
    baseUrl: "http://core.test",
    token: () => token.value,
    fetch: core.fetch,
    onUnauthorized: () => unauthorized++,
  });
  const oplog = memoryOplog(
    Array.from({ length: count }, (_, i) => makeOp("doc.rename", { id: `d${i}`, title: `T${i}` })),
  );
  const rejected: RejectedChange[] = [];
  const warnings: UploadWarning[] = [];
  const uploader = createUploader({
    api,
    oplog,
    backoff: fast,
    onRejected: (r) => rejected.push(...r),
    onWarnings: (w) => warnings.push(...w),
  });
  return { core, api, oplog, uploader, rejected, warnings, unauthorized: () => unauthorized };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

describe("uploader", () => {
  test("a body the server could not merge is among the refused changes, with what was written", async () => {
    const { core, api, rejected, warnings } = setup(0);
    const oplog = memoryOplog([
      makeOp("doc.updateBody", { id: "page", markdown: "mine", base: "before" }),
      makeOp("doc.rename", { id: "page", title: "T" }),
    ]);
    const [entry] = await oplog.list();
    // As the core answers.
    core.hook = ({ path }) =>
      path === "/v1/sync/upload"
        ? Response.json({
            results: oplog.entries.map(({ id, operation }) => ({
              id,
              operation,
              status: "applied",
              ...(operation === "doc.updateBody"
                ? {
                    warnings: ["doc.updateBody page: conflicts with changes made since its base"],
                    conflicts: [{ id: "page", details: { reason: "conflict", theirs: "theirs" } }],
                  }
                : {}),
            })),
          })
        : undefined;
    const uploader = createUploader({
      api,
      oplog,
      backoff: fast,
      onRejected: (r) => rejected.push(...r),
      onWarnings: (w) => warnings.push(...w),
    });
    expect(await uploader.drain()).toEqual({ uploaded: 1, rejected: 1, batches: 1 });
    expect(rejected).toMatchObject([
      {
        operationId: entry!.id,
        operation: "doc.updateBody",
        input: { markdown: "mine" },
        reason: { code: "conflict" },
      },
    ]);
    expect(rejected[0]!.reason.message).toBe(
      "Someone else changed the same text of this page. Their text was kept.",
    );
    expect(warnings).toEqual([]);
    expect(await oplog.list()).toEqual([]);
  });

  test("drains the log oldest first in batches of at most 500", async () => {
    const { core, oplog, uploader } = setup(1203);
    const ids = (await oplog.list()).map((e) => e.id);
    const result = await uploader.drain();
    expect(result).toEqual({ uploaded: 1203, rejected: 0, batches: 3 });
    expect(core.uploads.map((batch) => batch.length)).toEqual([500, 500, 203]);
    expect(core.applied.map((e) => e.id)).toEqual(ids);
    expect(oplog.entries).toHaveLength(0);
  });

  test("keeps each request under the size cap, a larger entry going alone", async () => {
    const core = createFakeCore();
    const api = createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    });
    const body = (n: number) => "x".repeat(n);
    const oplog = memoryOplog([
      makeOp("doc.updateBody", { id: "a", markdown: body(400) }),
      makeOp("doc.updateBody", { id: "b", markdown: body(400) }),
      makeOp("doc.updateBody", { id: "c", markdown: body(3000) }),
      makeOp("doc.rename", { id: "d", title: "D" }),
      makeOp("doc.rename", { id: "e", title: "E" }),
    ]);
    const ids = (await oplog.list()).map((e) => e.id);
    const uploader = createUploader({ api, oplog, backoff: fast, batchBytes: 1500 });
    expect(await uploader.drain()).toEqual({ uploaded: 5, rejected: 0, batches: 3 });
    expect(core.uploads).toEqual([ids.slice(0, 2), ids.slice(2, 3), ids.slice(3)]);
    expect(core.applied.map((e) => e.id)).toEqual(ids);
    expect(oplog.entries).toHaveLength(0);
  });

  test("drops rejected entries, surfaces them with the reason, and keeps going", async () => {
    const { core, oplog, uploader, rejected, warnings } = setup(5);
    const entries = await oplog.list();
    core.decide = (entry) =>
      entry.id === entries[1]!.id || entry.id === entries[3]!.id
        ? { status: "rejected", error: { code: "forbidden", message: "No edit access" } }
        : entry.id === entries[4]!.id
          ? { status: "applied", warnings: ["body not stored: edit through collab"] }
          : { status: "applied" };
    expect(await uploader.drain()).toEqual({ uploaded: 3, rejected: 2, batches: 1 });
    expect(oplog.entries).toHaveLength(0);
    expect(rejected.map((r) => [r.operationId, r.reason.code])).toEqual([
      [entries[1]!.id, "forbidden"],
      [entries[3]!.id, "forbidden"],
    ]);
    expect(rejected[0]).toMatchObject({
      operation: "doc.rename",
      input: { id: "d1", title: "T1" },
    });
    expect(warnings).toEqual([
      expect.objectContaining({ operationId: entries[4]!.id, warnings: [expect.any(String)] }),
    ]);
  });

  test("treats duplicate replies as done (a retry after the server already applied them)", async () => {
    const { core, oplog, uploader } = setup(3);
    const entries = await oplog.list();
    core.ledger.set(entries[0]!.id, { status: "applied", entry: entries[0]! });
    core.ledger.set(entries[1]!.id, {
      status: "rejected",
      error: { code: "conflict", message: "x" },
      entry: entries[1]!,
    });
    const result = await uploader.drain();
    expect(result).toEqual({ uploaded: 2, rejected: 1, batches: 1 });
    expect(core.applied.map((e) => e.id)).toEqual([entries[2]!.id]);
  });

  test("survives a crash between the server applying a batch and the log removal", async () => {
    const { core, oplog, uploader } = setup(4);
    let drops = 1;
    core.hook = ({ path }) =>
      path === "/v1/sync/upload" && drops-- > 0 ? "drop-response" : undefined;
    // The response is lost after the server committed; the retry gets `duplicate` answers.
    const result = await uploader.drain();
    expect(result.uploaded).toBe(4);
    expect(core.uploads).toHaveLength(2);
    expect(core.applied).toHaveLength(4);
    expect(oplog.entries).toHaveLength(0);
  });

  test("simulated process crash: entries stay queued and are applied exactly once", async () => {
    const { core, oplog, api } = setup(3);
    // First process: the server applies the batch, then the process dies before `remove`.
    const crashing = createUploader({
      api,
      backoff: fast,
      oplog: {
        list: (options) => oplog.list(options),
        remove: () => Promise.reject(new Error("killed")),
      },
    });
    expect((await crashing.drain().catch((e: Error) => e)) as Error).toBeInstanceOf(Error);
    expect(oplog.entries).toHaveLength(3);
    // Second process: same log, same ids.
    const restarted = createUploader({ api, oplog, backoff: fast });
    expect(await restarted.drain()).toEqual({ uploaded: 3, rejected: 0, batches: 1 });
    expect(core.applied).toHaveLength(3);
  });

  test("retries 5xx storms and network errors with backoff, then gives up keeping the log", async () => {
    const { core, oplog, uploader } = setup(2);
    let failures = 3;
    core.hook = ({ path }) => {
      if (path !== "/v1/sync/upload" || failures-- <= 0) return undefined;
      return failures % 2 === 0
        ? "network"
        : new Response(JSON.stringify({ error: { code: "internal", message: "db down" } }), {
            status: 503,
          });
    };
    expect((await uploader.drain()).uploaded).toBe(2);
    expect(core.uploads).toHaveLength(1);

    // A storm longer than the retry budget: the drain fails, nothing is lost.
    oplog.entries.push(makeOp("doc.rename", { id: "x", title: "y" }));
    core.hook = ({ path }) =>
      path === "/v1/sync/upload" ? new Response("{}", { status: 502 }) : undefined;
    const error = await failure(uploader.drain());
    expect([error.kind, error.status, error.retryable]).toEqual(["server", 502, true]);
    expect(oplog.entries).toHaveLength(1);
  });

  test("stops at a 401 mid-upload and continues after signing in again", async () => {
    const token = { value: "token-1" as string | null };
    const { core, oplog, uploader, unauthorized } = setup(700, token);
    let calls = 0;
    core.hook = ({ path }) => {
      if (path !== "/v1/sync/upload") return undefined;
      // The session expires after the first batch.
      if (++calls === 2) core.sessions.delete("token-1");
      return undefined;
    };
    const error = await failure(uploader.drain());
    expect([error.kind, error.retryable]).toEqual(["auth", false]);
    expect(unauthorized()).toBe(1);
    expect(oplog.entries).toHaveLength(200);
    // New sign-in, new token.
    core.sessions.set("token-2", "user-1");
    token.value = "token-2";
    expect((await uploader.drain()).uploaded).toBe(200);
    expect(core.applied).toHaveLength(700);
    expect(new Set(core.applied.map((e) => e.id)).size).toBe(700);
  });

  test("a change larger than the server takes is set aside with a reason, and the others go", async () => {
    const { core, oplog, uploader, rejected } = setup(5);
    const entries = await oplog.list();
    const large = entries[2]!;
    // As the core, or a proxy before it, refuses a body over its limit.
    core.hook = ({ path, body }) =>
      path === "/v1/sync/upload" &&
      (body as { operations: { id: string }[] }).operations.some((e) => e.id === large.id)
        ? new Response("Payload Too Large", { status: 413 })
        : undefined;
    expect(await uploader.drain()).toMatchObject({ uploaded: 4, rejected: 1 });
    expect(core.applied.map((e) => e.id)).toEqual(
      entries.filter((e) => e !== large).map((e) => e.id),
    );
    expect(rejected).toMatchObject([
      { operationId: large.id, input: large.input, reason: { code: "payload_too_large" } },
    ]);
    expect(oplog.entries).toHaveLength(0);
  });

  // A core that is up and fails on some changes: the error names the one, with the results before it.
  function failsOn(core: FakeCore, ids: Set<string>, retry = false) {
    const tried: string[] = [];
    core.hook = ({ path, body }) => {
      if (path !== "/v1/sync/upload") return undefined;
      const { operations } = body as { operations: AppliedOperation[] };
      const at = operations.findIndex((entry) => ids.has(entry.id));
      const before = at === -1 ? operations : operations.slice(0, at);
      for (const entry of before)
        if (!core.applied.some((e) => e.id === entry.id)) core.applied.push(entry);
      const results = before.map(({ id, operation }) => ({ id, operation, status: "applied" }));
      if (at === -1) return Response.json({ results });
      const { id: operationId, operation } = operations[at]!;
      tried.push(operationId);
      const details = { processed: at, operationId, operation, retry, results };
      const error = { code: "change_failed", message: "The server failed on this change", details };
      return Response.json({ error }, { status: 500 });
    };
    return tried;
  }

  test("a change the server fails on every time is set aside with a reason, and the others go", async () => {
    const { core, oplog, uploader, rejected } = setup(5);
    const entries = await oplog.list();
    const bad = entries[2]!;
    const tried = failsOn(core, new Set([bad.id]));
    expect(await uploader.drain()).toMatchObject({ uploaded: 4, rejected: 1 });
    expect(core.applied).toEqual(entries.filter((e) => e !== bad));
    // Not at the first failure.
    expect(tried).toEqual(Array(5).fill(bad.id));
    expect(rejected).toMatchObject([
      { operationId: bad.id, input: bad.input, reason: { code: "change_failed" } },
    ]);
    expect(oplog.entries).toEqual([]);
  });

  test("a change the server failed on once is only sent again", async () => {
    const { core, oplog, uploader, rejected } = setup(3);
    const entries = await oplog.list();
    const ids = new Set([entries[1]!.id]);
    failsOn(core, ids);
    const { hook } = core;
    core.hook = async (request) => {
      const answer = await hook!(request);
      ids.clear();
      return answer;
    };
    expect(await uploader.drain()).toMatchObject({ uploaded: 3, rejected: 0 });
    expect(core.applied).toEqual(entries);
    expect(rejected).toEqual([]);
  });

  test("several bad changes in a row are set aside once a later one gets through", async () => {
    const { core, oplog, uploader, rejected } = setup(7);
    const entries = await oplog.list();
    const bad = entries.slice(1, 6);
    failsOn(core, new Set(bad.map((e) => e.id)));
    expect(await uploader.drain()).toMatchObject({ uploaded: 2, rejected: 5 });
    expect(core.applied).toEqual([entries[0]!, entries[6]!]);
    expect(rejected.map((r) => r.operationId)).toEqual(bad.map((e) => e.id));
  });

  test("a server that fails on everything loses nothing, and takes it all once it works", async () => {
    const { core, oplog, uploader, rejected } = setup(40);
    const entries = await oplog.list();
    const ids = new Set(entries.map((e) => e.id));
    const tried = failsOn(core, ids);
    expect((await failure(uploader.drain())).code).toBe("change_failed");
    expect(oplog.entries).toEqual(entries);
    expect(rejected).toEqual([]);
    // Three with every try, seven with one.
    expect(tried).toHaveLength(22);
    ids.clear();
    expect(await uploader.drain()).toMatchObject({ uploaded: 40, rejected: 0 });
    expect(core.applied).toEqual(entries);
  });

  test("a change that may pass later is tried in later runs before it is set aside", async () => {
    const { core, oplog, uploader, rejected } = setup(2);
    const [bad, good] = await oplog.list();
    failsOn(core, new Set([bad!.id]), true);
    let runs = 0;
    while (oplog.entries.length > 0) {
      runs++;
      await uploader.drain().catch(() => {});
      if (oplog.entries.length > 0) expect(rejected).toEqual([]);
    }
    expect(runs).toBeGreaterThan(1);
    expect(core.applied).toEqual([good!]);
    expect(rejected.map((r) => r.operationId)).toEqual([bad!.id]);
  });

  test("a bad change behind one that is too large does not hold up the queue either", async () => {
    const { core, oplog, uploader, rejected } = setup(6);
    const entries = await oplog.list();
    const [large, bad] = [entries[1]!, entries[4]!];
    failsOn(core, new Set([bad.id]));
    const { hook } = core;
    core.hook = (request) =>
      (request.body as { operations: AppliedOperation[] }).operations.some((e) => e.id === large.id)
        ? new Response("Payload Too Large", { status: 413 })
        : hook!(request);
    expect(await uploader.drain()).toMatchObject({ uploaded: 4, rejected: 2 });
    expect(rejected.map((r) => [r.operationId, r.reason.code])).toEqual([
      [large.id, "payload_too_large"],
      [bad.id, "change_failed"],
    ]);
  });

  test("an outage, as every server before says it, passes over nothing", async () => {
    const { core, oplog, uploader, rejected } = setup(3);
    core.hook = ({ path }) =>
      path === "/v1/sync/upload"
        ? Response.json(
            { error: { code: "upload_failed", message: "later", details: { processed: 1 } } },
            { status: 503 },
          )
        : undefined;
    expect((await failure(uploader.drain())).code).toBe("upload_failed");
    expect(oplog.entries).toHaveLength(3);
    expect(rejected).toEqual([]);
  });

  test("never spins when the server answers fewer entries than sent", async () => {
    const { core, oplog, uploader } = setup(3);
    core.hook = ({ path, body }) => {
      if (path !== "/v1/sync/upload") return undefined;
      const [first] = (body as { operations: Array<{ id: string; operation: string }> }).operations;
      return new Response(
        JSON.stringify({
          results: [{ id: first!.id, operation: first!.operation, status: "applied" }],
        }),
      );
    };
    const error = await failure(uploader.drain());
    // Shown in the sync details as it is.
    expect(error.message).toBe("Lydie Cloud handled 1 of 3 changes. The rest are still waiting.");
    expect(oplog.entries).toHaveLength(2);
  });

  test("sends doc.create's teamspaceId as the runtime recorded it", async () => {
    const core = createFakeCore();
    const api = createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    });
    const oplog = memoryOplog([
      makeOp("doc.create", { workspaceId: "ws", id: "a", parentId: null, title: "Private" }),
      makeOp("doc.create", { workspaceId: "ws", id: "b", parentId: null, teamspaceId: "ts-1" }),
      makeOp("doc.create", { workspaceId: "ws", id: "c", parentId: null, teamspaceId: null }),
    ]);
    await createUploader({ api, oplog }).drain();
    expect(core.applied.map((e) => (e.input as { teamspaceId?: unknown }).teamspaceId)).toEqual([
      undefined,
      "ts-1",
      null,
    ]);
  });
});
