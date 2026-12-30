import type { Store } from "@lydie/store";
// The sync service's stream, for one batch of changes at a time (as in the store's powersync-apply.test.ts).
import { SyncStreamConnectionMethod } from "@powersync/common";

import { BUCKET, lastSyncedOp } from "../../../store/test/native.ts";

export type Put = { id: string; data: Record<string, unknown> };

const DEADLINE_MS = 30_000;

export async function syncFrom(store: Store) {
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/sync/stream"))
        return new Response("not found", { status: 404 });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          controller.enqueue(encoder.encode(`${JSON.stringify({ token_expires_in: 3600 })}\n`));
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    },
  });
  await store.db.connect(
    {
      fetchCredentials: async () => ({ endpoint: `http://localhost:${server.port}`, token: "t" }),
      uploadData: async () => {},
    },
    { connectionMethod: SyncStreamConnectionMethod.HTTP },
  );
  let opId = await lastSyncedOp(store);
  let isFirst = true;
  let checksum = 0;
  return {
    // Written out ahead, so that the server's own work is not measured. Returns what sends it, which
    // resolves when it is in the database.
    batch(puts: readonly Put[]): () => Promise<void> {
      const data = puts.map(({ id, data: row }) => {
        opId += 1;
        checksum = (checksum + opId) >>> 0;
        return {
          op_id: String(opId),
          op: "PUT",
          object_type: "documents",
          object_id: id,
          checksum: opId,
          subkey: null,
          data: JSON.stringify(row),
        };
      });
      const last = { last_op_id: String(opId), write_checkpoint: null };
      const bucket = { bucket: BUCKET, checksum, priority: 3, count: opId };
      const lines = [
        isFirst
          ? { checkpoint: { ...last, buckets: [bucket] } }
          : { checkpoint_diff: { ...last, updated_buckets: [bucket], removed_buckets: [] } },
        { data: { bucket: BUCKET, has_more: false, after: null, next_after: null, data } },
        { checkpoint_complete: { last_op_id: String(opId) } },
      ];
      isFirst = false;
      const bytes = encoder.encode(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
      return async () => {
        const before = store.db.currentStatus.lastSyncedAt?.getTime() ?? 0;
        const applied = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Nothing was synced")), DEADLINE_MS);
          const off = store.db.registerListener({
            statusChanged(status) {
              const { downloadError } = status.dataFlowStatus;
              if (!downloadError && (status.lastSyncedAt?.getTime() ?? 0) <= before) return;
              off();
              clearTimeout(timer);
              if (downloadError) reject(downloadError);
              else resolve();
            },
          });
        });
        stream!.enqueue(bytes);
        await applied;
      };
    },
    async close() {
      await store.db.disconnect();
      await server.stop(true);
    },
  };
}
