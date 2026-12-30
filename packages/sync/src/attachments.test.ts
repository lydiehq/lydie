import { afterEach, describe, expect, test } from "bun:test";

import { createFakeCore, testUuid } from "../test/fake-core.ts";
import { closeTestStores, createDoc, openTestStore } from "../test/store.ts";
import { createAttachmentSync, sha256Hex } from "./attachments.ts";
import type { RefusedUpload } from "./attachments.ts";
import { createApiClient } from "./http.ts";
import type { BlobPort } from "./types.ts";

afterEach(() => closeTestStores());

function memoryBlob(): BlobPort & { data: Map<string, Uint8Array> } {
  const data = new Map<string, Uint8Array>();
  return {
    data,
    put: async (key, value) => void data.set(key, value),
    get: async (key) => data.get(key) ?? null,
    delete: async (key) => void data.delete(key),
    has: async (key) => data.has(key),
  };
}

async function addAttachment(
  store: Awaited<ReturnType<typeof openTestStore>>["store"],
  blob: BlobPort,
  documentId: string,
  bytes: string,
  contentType = "text/plain",
) {
  const data = new TextEncoder().encode(bytes);
  const sha256 = await sha256Hex(data);
  await blob.put(sha256, data);
  const id = testUuid();
  const now = new Date().toISOString();
  await store.ports.db.write(async (tx) => {
    await tx.attachments!.insert({
      id,
      workspaceId: "ws-1",
      documentId,
      filename: "a.txt",
      contentType,
      size: data.byteLength,
      sha256,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      createdBy: "user-1",
      updatedBy: "user-1",
    });
  });
  return { id, sha256, data };
}

async function setup() {
  const { store } = await openTestStore();
  const core = createFakeCore();
  const blob = memoryBlob();
  const api = createApiClient({
    baseUrl: "http://core.test",
    token: () => "token-1",
    fetch: core.fetch,
  });
  const sync = createAttachmentSync({ api, store, blob, fetch: core.fetch });
  const doc = await createDoc(store, { workspaceId: "ws-1", title: "Doc" });
  return { store, core, blob, sync, doc, api };
}

describe("attachment uploads", () => {
  test("prepareUpload → PUT → uploaded, with progress; identical bytes are sent once", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const first = await addAttachment(store, blob, doc.id, "hello");
    const second = await addAttachment(store, blob, doc.id, "hello");
    const seen: number[] = [];
    sync.progress.subscribe((p) => seen.push(Object.keys(p).length));
    expect(await sync.run()).toEqual({ uploaded: 2, waiting: 0, failed: 0, rejected: 0 });
    expect(core.blobs.get(first.sha256)).toEqual(first.data);
    expect(core.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
    expect((await store.uploads.get(second.id))?.state).toBe("uploaded");
    expect(seen).toContain(1);
    expect(sync.progress.get()).toEqual({});
  });

  test("waits while the document is not on the server yet", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "x");
    core.knownDocuments = new Set();
    expect(await sync.run()).toEqual({ uploaded: 0, waiting: 1, failed: 0, rejected: 0 });
    expect((await store.uploads.get(a.id))?.state).toBe("local");
    core.knownDocuments = null;
    expect((await sync.run()).uploaded).toBe(1);
  });

  test("bytes of a page the server refused are rejected, not waited for", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "x");
    // The page's operation was refused: it left the queue and the server never had it.
    await store.oplog.remove((await store.oplog.list()).map((e) => e.id));
    core.knownDocuments = new Set();
    expect(await sync.run()).toEqual({ uploaded: 0, waiting: 0, failed: 0, rejected: 1 });
    expect((await store.uploads.get(a.id))?.state).toBe("rejected");
  });

  test("an attachment purged before its bytes went leaves no upload row", async () => {
    const { store, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "gone");
    // The row alone, as if the upload row had outlived it.
    await store.db.execute("DELETE FROM attachments WHERE id = ?", [a.id]);
    await sync.run();
    expect(await store.uploads.get(a.id)).toBeNull();
  });

  test("resumes after a crash mid-upload (state left at 'uploading')", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "resume me");
    let drop = true;
    core.hook = ({ method }) => (method === "PUT" && drop ? "network" : undefined);
    const error = await sync.run().catch((e: Error) => e);
    expect((error as Error).message).toContain("connection refused");
    expect((await store.uploads.get(a.id))?.state).toBe("failed");
    drop = false;
    // A new instance (after a restart) picks it up from the table.
    const api = createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    });
    const restarted = createAttachmentSync({ api, store, blob, fetch: core.fetch });
    expect((await restarted.run()).uploaded).toBe(1);
    expect((await store.uploads.get(a.id))?.attempts).toBe(2);
  });

  test("a refused file is rejected for good and skipped afterwards", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "MZ", "application/x-msdownload");
    expect(await sync.run()).toEqual({ uploaded: 0, waiting: 0, failed: 0, rejected: 1 });
    expect(await store.uploads.get(a.id)).toMatchObject({
      state: "rejected",
      error: expect.stringContaining("cannot be attached"),
    });
    const before = core.requests.length;
    await sync.run();
    expect(core.requests.length).toBe(before);
  });

  test("a file that fails does not keep the others, and storage's refusal is final after three", async () => {
    const { store, core, blob, doc } = await setup();
    const bad = await addAttachment(store, blob, doc.id, "refused");
    const good = await addAttachment(store, blob, doc.id, "fine");
    core.hook = ({ method, path }) =>
      method === "PUT" && path.includes(bad.sha256)
        ? new Response("no", { status: 403 })
        : undefined;
    const refused: RefusedUpload[] = [];
    const api = createApiClient({
      baseUrl: "http://core.test",
      token: () => "token-1",
      fetch: core.fetch,
    });
    const sync = createAttachmentSync({
      api,
      store,
      blob,
      fetch: core.fetch,
      onRefused: (upload) => refused.push(upload),
    });
    const failure = async () => (await sync.run().catch((e: Error) => e)) as Error;
    expect((await failure()).message).toContain("403");
    expect((await store.uploads.get(good.id))?.state).toBe("uploaded");
    expect((await store.uploads.get(bad.id))?.state).toBe("failed");
    await failure();
    expect(refused).toEqual([]);
    expect(await sync.run()).toMatchObject({ rejected: 1, failed: 0 });
    expect(refused).toEqual([
      {
        id: bad.id,
        workspaceId: "ws-1",
        documentId: doc.id,
        filename: "a.txt",
        reason: { code: "storage_refused", message: "storage refused the file (403)" },
      },
    ]);
    const before = core.requests.length;
    await sync.run();
    expect(core.requests.length).toBe(before);
  });

  test("a build the server finds too old keeps its files for after the update", async () => {
    const { store, core, blob, sync, doc } = await setup();
    const a = await addAttachment(store, blob, doc.id, "x");
    core.hook = () =>
      Response.json({ error: { code: "client_outdated", message: "Update" } }, { status: 426 });
    expect(await sync.run().catch((e: Error) => e)).toBeInstanceOf(Error);
    expect((await store.uploads.get(a.id))?.state).toBe("failed");
  });

  test("without a connection only the first file is tried", async () => {
    const { store, core, blob, sync, doc } = await setup();
    for (const bytes of ["one", "two", "three"]) await addAttachment(store, blob, doc.id, bytes);
    core.hook = () => "network";
    expect(await sync.run().catch((e: Error) => e)).toBeInstanceOf(Error);
    expect(core.requests).toHaveLength(1);
  });

  test("download URLs are cached until shortly before they expire", async () => {
    const { sync, core } = await setup();
    const one = await sync.downloadUrl("att-1");
    expect(await sync.downloadUrl("att-1")).toBe(one);
    expect(core.requests.filter((r) => r.path.endsWith("/download-url"))).toHaveLength(1);
  });

  test("a download URL the storage calls expired is asked for anew, once", async () => {
    const { store, blob, doc, core, api } = await setup();
    const { id, data } = await addAttachment(store, blob, doc.id, "x");
    let refusals = 1;
    const sync = createAttachmentSync({
      api,
      store,
      blob,
      fetch: async () =>
        refusals-- > 0 ? new Response("expired", { status: 403 }) : new Response(data),
    });
    expect(await sync.download(id)).toEqual(data);
    expect(core.requests.filter((r) => r.path.endsWith("/download-url"))).toHaveLength(2);
    refusals = 5;
    const failure = await sync.download(id).catch((error: Error) => error.message);
    expect(failure).toBe(`Download of ${id} failed: 403`);
    expect(refusals).toBe(3);
  });
});
