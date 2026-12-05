import { describe, expect, it } from "bun:test";

import { addAttachment } from "./attachments.ts";
import { collectBlobs, scheduleBlobCollection } from "./blob-gc.ts";
import { createMemoryPorts } from "./memory/index.ts";
import type { Blob } from "./ports.ts";
import { createRuntime } from "./runtime.ts";

const WS = "ws1";
const HOUR = 3_600_000;

function setup() {
  const ports = createMemoryPorts();
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u1" } });
  const add = (text: string, blob: Blob = ports.blob) =>
    addAttachment(runtime, blob, {
      workspaceId: WS,
      filename: `${text}.txt`,
      contentType: "text/plain",
      data: new TextEncoder().encode(text),
    });
  return { ports, runtime, ops: runtime.ops, add };
}

const later = () => Date.now() + HOUR;

describe("collectBlobs", () => {
  it("keeps bytes that an upload reuses between a purge and the sweep", async () => {
    const { ports, ops, add } = setup();
    const a = await add("same");
    await ops.attachment.delete({ id: a.id });
    await ops.attachment.purge({ id: a.id });
    // The same bytes again: the store already has them, so they are not written.
    const b = await add("same");
    expect(b.sha256).toBe(a.sha256);
    expect(await collectBlobs(ports, { now: later() })).toEqual({
      deleted: [],
      failed: [],
      referenced: [a.sha256],
    });
    expect(await ports.blob.get(b.sha256)).not.toBeNull();
  });

  it("does not delete bytes an upload in progress found", async () => {
    const { ports, ops, add } = setup();
    const a = await add("same");
    await ops.attachment.delete({ id: a.id });
    await ops.attachment.purge({ id: a.id });
    // The sweep starts while the upload is between `has` and attachment.create.
    let sweep!: Promise<unknown>;
    let sweepDone = false;
    let listed!: () => void;
    const hasListed = new Promise<void>((resolve) => (listed = resolve));
    const slow: Blob = {
      ...ports.blob,
      list: async () => {
        const entries = await ports.blob.list!();
        listed();
        return entries;
      },
      has: async (key) => {
        const found = await ports.blob.has!(key);
        sweep = collectBlobs({ db: ports.db, blob: slow }, { now: later() }).finally(
          () => (sweepDone = true),
        );
        await hasListed;
        // Only microtasks remain before the sweep reaches the gate (memory ports do no I/O);
        // one macrotask lets them all run.
        await new Promise((resolve) => setImmediate(resolve));
        expect(sweepDone).toBe(false);
        return found;
      },
    };
    await add("same", slow);
    expect(await sweep).toMatchObject({ deleted: [], referenced: [a.sha256] });
    expect(await ports.blob.get(a.sha256)).not.toBeNull();
  });

  it("deletes unreferenced old bytes, keeps young, referenced and trashed ones", async () => {
    const { ports, ops, add } = setup();
    const live = await add("live");
    const trashed = await add("trashed");
    await ops.attachment.delete({ id: trashed.id });
    const purged = await add("purged");
    await ops.attachment.delete({ id: purged.id });
    await ops.attachment.purge({ id: purged.id });
    // Not old enough yet.
    expect((await collectBlobs(ports)).deleted).toEqual([]);
    const result = await collectBlobs(ports, { now: later() });
    expect(result.deleted).toEqual([purged.sha256]);
    expect(result.referenced.sort()).toEqual([live.sha256, trashed.sha256].sort());
    expect(await ports.blob.get(purged.sha256)).toBeNull();
    // Trashed bytes are still there to restore.
    await ops.attachment.restore({ id: trashed.id });
    expect(await ports.blob.get(trashed.sha256)).not.toBeNull();
  });

  it("only considers the keys given", async () => {
    const { ports } = setup();
    await ports.blob.put("a".repeat(64), new Uint8Array([1]));
    await ports.blob.put("b".repeat(64), new Uint8Array([2]));
    const result = await collectBlobs(ports, { now: later(), keys: ["b".repeat(64)] });
    expect(result.deleted).toEqual(["b".repeat(64)]);
    expect(await ports.blob.has!("a".repeat(64))).toBe(true);
  });

  it("tries a failed delete again on the next run", async () => {
    const { ports } = setup();
    const key = "c".repeat(64);
    await ports.blob.put(key, new Uint8Array([1]));
    let fail = true;
    const blob: Blob = {
      ...ports.blob,
      delete: async (k) => {
        if (fail) throw new Error("EBUSY");
        await ports.blob.delete(k);
      },
    };
    expect(await collectBlobs({ db: ports.db, blob }, { now: later() })).toMatchObject({
      deleted: [],
      failed: [key],
    });
    expect(await ports.blob.has!(key)).toBe(true);
    fail = false;
    expect((await collectBlobs({ db: ports.db, blob }, { now: later() })).deleted).toEqual([key]);
    expect(await ports.blob.has!(key)).toBe(false);
  });

  it("does nothing for a store that cannot list its keys", async () => {
    const { ports } = setup();
    await ports.blob.put("d".repeat(64), new Uint8Array([1]));
    const { list: _, ...blob } = ports.blob;
    expect((await collectBlobs({ db: ports.db, blob }, { now: later() })).deleted).toEqual([]);
  });

  it("runs on a schedule until stopped", async () => {
    const { ports } = setup();
    await ports.blob.put("e".repeat(64), new Uint8Array([1]));
    const results: string[][] = [];
    const gc = scheduleBlobCollection(ports, {
      graceMs: 0,
      onResult: (r) => results.push(r.deleted),
    });
    await gc.run();
    await gc.stop();
    expect(results.flat()).toEqual(["e".repeat(64)]);
  });
});
