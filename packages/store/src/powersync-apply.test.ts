// What the server sends goes through PowerSync's own code (the SDK and its SQLite extension) into
// the real store, with the store's triggers on the tables it writes. A PowerSync upgrade that
// writes rows differently fails here, not on people's devices (2.0.0-alpha.11 stopped syncing).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SyncStreamConnectionMethod } from "@powersync/common";

import type { Store } from "./store.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

const WS = "ws1";
const BUCKET = "documents[]";

type Op = { op: "PUT" | "REMOVE"; id: string; data?: Record<string, unknown> };

// The PowerSync service's HTTP sync stream (NDJSON), one checkpoint per `send`.
function fakeService() {
  const encoder = new TextEncoder();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const lines: string[] = [];
  let opId = 0;
  let checksum = 0;
  let count = 0;
  const server = Bun.serve({
    port: 0,
    // The stream stays open between checkpoints.
    idleTimeout: 0,
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/sync/stream")) {
        return new Response("not found", { status: 404 });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.add(controller);
          // As the service does: connect() waits for the stream's first line.
          controller.enqueue(encoder.encode(`${JSON.stringify({ token_expires_in: 3600 })}\n`));
          for (const line of lines) controller.enqueue(encoder.encode(line));
        },
        cancel() {
          for (const c of streams) if (c.desiredSize === null) streams.delete(c);
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    },
  });
  const emit = (line: object) => {
    const text = `${JSON.stringify(line)}\n`;
    lines.push(text);
    for (const controller of streams) {
      try {
        controller.enqueue(encoder.encode(text));
      } catch {
        streams.delete(controller);
      }
    }
  };
  return {
    url: `http://localhost:${server.port}`,
    send(ops: Op[]) {
      const first = opId === 0;
      const data = ops.map((o) => {
        opId += 1;
        count += 1;
        checksum = (checksum + opId) >>> 0;
        return {
          op_id: String(opId),
          op: o.op,
          object_type: "documents",
          object_id: o.id,
          checksum: opId,
          subkey: null,
          data: o.data ? JSON.stringify(o.data) : null,
        };
      });
      const bucket = { bucket: BUCKET, checksum, priority: 3, count };
      emit(
        first
          ? { checkpoint: { last_op_id: String(opId), write_checkpoint: null, buckets: [bucket] } }
          : {
              checkpoint_diff: {
                last_op_id: String(opId),
                write_checkpoint: null,
                updated_buckets: [bucket],
                removed_buckets: [],
              },
            },
      );
      emit({ data: { bucket: BUCKET, has_more: false, after: null, next_after: null, data } });
      emit({ checkpoint_complete: { last_op_id: String(opId) } });
    },
    stop: () => server.stop(true),
  };
}

// happy-dom's AbortController (test/setup.ts) is not one Bun's fetch accepts.
beforeAll(() => GlobalRegistrator.unregister());
afterAll(() => GlobalRegistrator.register());

const stops: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await closeTestStores();
});

async function connect(store: Store, url: string) {
  await store.db.connect(
    {
      fetchCredentials: async () => ({ endpoint: url, token: "token" }),
      uploadData: async () => {},
    },
    { connectionMethod: SyncStreamConnectionMethod.HTTP },
  );
  stops.push(() => store.db.disconnect());
}

// Resolves once `read` gives `expected`; fails with PowerSync's error if applying the data failed.
async function synced(store: Store, read: () => Promise<unknown>, expected: unknown) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const error = store.db.currentStatus.dataFlowStatus.downloadError;
    if (error) throw error;
    const value = await read();
    if (Bun.deepEquals(value, expected)) return;
    if (Date.now() > deadline) expect(value).toEqual(expected);
    await Bun.sleep(20);
  }
}

const doc = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  workspace_id: WS,
  parent_id: null,
  title,
  sort_key: "a0",
  properties: JSON.stringify({ status: title }),
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  deleted_at: null,
  ...extra,
});

test("documents the server creates, changes and removes reach the store and its indexes", async () => {
  const { store } = await openTestStore("synced");
  const service = fakeService();
  stops.push(service.stop);
  await connect(store, service.url);

  const id = "01a1df14-1fa0-3793-242a-43fc6c7617a5";
  const state = async () => ({
    row: await store.db.getAll("SELECT title, properties FROM documents WHERE id = ?", [id]),
    props: await store.db.getAll("SELECT title, json(props) AS props FROM doc_props WHERE id = ?", [
      id,
    ]),
    search: (await store.search(WS, "plan")).map((h) => h.title),
  });

  service.send([{ op: "PUT", id, data: doc(id, "Launch plan") }]);
  await synced(store, state, {
    row: [{ title: "Launch plan", properties: '{"status":"Launch plan"}' }],
    props: [{ title: "Launch plan", props: '{"status":"Launch plan"}' }],
    search: ["Launch plan"],
  });

  service.send([{ op: "PUT", id, data: doc(id, "Release plan", { sort_key: "a1" }) }]);
  await synced(store, state, {
    row: [{ title: "Release plan", properties: '{"status":"Release plan"}' }],
    props: [{ title: "Release plan", props: '{"status":"Release plan"}' }],
    search: ["Release plan"],
  });

  service.send([{ op: "REMOVE", id }]);
  await synced(store, state, { row: [], props: [], search: [] });
});
