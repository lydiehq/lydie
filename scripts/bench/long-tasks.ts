// The longest the shared core holds its thread, without compiled JavaScript as on a phone:
//
//   BUN_JSC_useJIT=false bun scripts/bench/long-tasks.ts [part of a name]
//
// A task is what runs between two turns of the event loop, in this thread's processor time, so other
// work on the machine hardly counts. The native app runs the core on one thread: a call waits for the
// task before it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { planFolder } from "@lydie/contract/files";
import { extract, parse, parseInPieces, reconcile, save } from "@lydie/markdown";
import { createRuntime } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";
import * as Y from "yjs";

import { clearParseCache } from "../../packages/markdown/src/parse.ts";
import { createCollab } from "../../packages/sync/src/collab/collab.ts";
import { createApiClient } from "../../packages/sync/src/http.ts";
import {
  createHostedSync,
  createUploader,
  planHandoff,
  runHandoff,
} from "../../packages/sync/src/index.ts";
import { createObservable } from "../../packages/sync/src/types.ts";
import { createFakeCore, makeOp } from "../../packages/sync/test/fake-core.ts";
import { seedWorkspace } from "../seed/seed.ts";

const PAGES = Number(process.env.BENCH_NOTES ?? 5_000);
const BUDGET_MS = 16;
const only = process.argv[2] ?? "";

const pause = () => new Promise((resolve) => setImmediate(resolve));

async function longest(name: string, run: () => unknown): Promise<void> {
  if (!name.includes(only)) return;
  let isOver = false;
  const tasks: number[] = [];
  let last = process.threadCpuUsage();
  const tick = () => {
    const spent = process.threadCpuUsage(last);
    last = process.threadCpuUsage();
    tasks.push((spent.user + spent.system) / 1000);
    if (!isOver) setImmediate(tick);
  };
  setImmediate(tick);
  const started = performance.now();
  await run();
  const took = performance.now() - started;
  await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  isOver = true;
  tasks.sort((a, b) => b - a);
  const over = tasks.filter((ms) => ms > BUDGET_MS).length;
  const [first = 0, second = 0] = tasks;
  console.log(
    `${over > 0 ? "OVER" : "ok  "} ${name.padEnd(44)} longest ${first.toFixed(1).padStart(7)} ms, then ${second
      .toFixed(1)
      .padStart(7)}; ${String(over).padStart(4)} over ${BUDGET_MS}; ${took.toFixed(0)} ms in all`,
  );
}

const dir = mkdtempSync(join(tmpdir(), "lydie-long-"));
const local = await openNodeStore({ path: join(dir, "local.sqlite") });
const workspaceId = "0192f000-0000-7000-8000-000000000001";
const seeded = await seedWorkspace(local, {
  workspaceId,
  notes: PAGES,
  dbRows: 2_000,
  projectRows: 200,
  blocks: 100,
});

const core = createFakeCore();
const api = createApiClient({
  baseUrl: "http://core.test",
  token: () => "token-1",
  // An answer comes in a later turn of the event loop, as from a network.
  fetch: async (input, init) => {
    await pause();
    return core.fetch(input, init);
  },
});
const { version } = makeOp("doc.create", {});

try {
  // Uploads
  const synced = await openNodeStore({ path: join(dir, "synced.sqlite"), mode: "synced" });
  const runtime = createRuntime({
    ...synced.ports,
    actor: { type: "user", id: "user-1" },
  });
  if ("upload".includes(only) || only.includes("upload")) {
    await runtime.transaction("Seed", async (ops) => {
      for (let i = 0; i < PAGES; i++)
        await ops.doc.create({
          workspaceId,
          title: `Page ${i}`,
          markdown: `Text ${i}\n`.repeat(20),
        });
    });
  }
  const sync = createHostedSync({
    store: synced,
    api,
    session: createObservable({
      status: "signed-in",
      user: { id: "user-1", email: "", name: "", image: null },
      token: "token-1",
    }) as never,
    powersync: false,
  });
  await longest("upload the operation log", async () => {
    await sync.start();
    await sync.flush();
  });
  await longest("upload, everything refused", async () => {
    const entries = Array.from({ length: PAGES }, (_, i) =>
      makeOp("doc.create", { title: `Page ${i}`, workspaceId }),
    );
    core.decide = () =>
      ({ status: "rejected", error: { code: "forbidden", message: "No" } }) as never;
    let queue = entries;
    await createUploader({
      api,
      oplog: {
        list: async ({ limit } = {}) => queue.slice(0, limit),
        remove: async (ids) => void (queue = queue.slice(ids.length)),
      },
    }).drain();
    core.decide = () => ({ status: "applied" });
  });
  await sync.stop();
  await synced.close();

  // Moving a workspace to the cloud
  const target = {
    api,
    userId: "user-1",
    workspaceId: "0192f000-0000-7000-8000-000000000002",
    teamspaceId: null,
    version,
  } as never;
  if ("move to the cloud".includes(only) || only.includes("move")) {
    let plan!: Awaited<ReturnType<typeof planHandoff>>;
    await longest("move to the cloud: plan", async () => {
      plan = await planHandoff({ store: local, workspaceId }, target);
    });
    await longest("move to the cloud: pages", () => runHandoff(plan));
  }

  // Export
  const tree = await local.query(queries.listTree(workspaceId));
  await longest("read the whole tree", () => local.query(queries.listTree(workspaceId)));
  await longest("lay out a folder", () =>
    planFolder({ workspaceId, documents: tree as never, databases: [], attachments: [] }),
  );

  // A collection's rows as a screen gets them, a thousand at a time
  await longest("read 1,000 rows of a collection", () =>
    local.queryView({ databaseId: seeded.databaseId, window: { offset: 0, limit: 1_000 } }),
  );

  // Text
  const section = (i: number) =>
    `## Part ${i}\n\nSome text with a [[Link ${i}]] and **bold** words #tag${i % 50}.\n\n- one\n- two ^b${i}\n\n`;
  const page = (sections: number) =>
    Array.from({ length: sections }, (_, i) => section(i)).join("");
  for (const [name, sections] of [
    ["10 KB", 120],
    ["100 KB", 1_200],
    ["1 MB", 12_000],
  ] as const) {
    const text = page(sections);
    const edited = text.replace("Some text", "Some other text");
    await longest(`read a page of ${name}, in pieces`, () => parseInPieces(text, pause));
    clearParseCache();
    await longest(`read a page of ${name}`, () => void parse(text));
    await longest(`index a page of ${name}`, () => void extract(text));
    const doc = parse(edited).doc;
    await longest(`save an edit in ${name}`, () => void save({ original: text, doc }));
    if (sections > 2_000) continue;
    const other = text.replaceAll("bold", "strong");
    await longest(
      `merge a file changed throughout, ${name}`,
      () => void reconcile({ base: text, disk: other, doc }),
    );
  }

  // Page text
  const ydoc = new Y.Doc();
  const updates: Uint8Array[] = [];
  ydoc.on("update", (update: Uint8Array) => updates.push(update));
  for (let i = 0; i < 5_000; i++) ydoc.getText("body").insert(i * 20, "twenty characters ok");
  await local.yjs.replace("long", Y.encodeStateAsUpdate(ydoc));
  for (const update of updates.slice(0, 199)) await local.yjs.append("long", update);
  const collab = createCollab({ token: () => new Promise(() => {}), persistence: local.yjs });
  await longest("open and store a page of 100,000 letters", async () => {
    const doc = collab.open("long");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "x");
    await collab.flush();
    doc.release();
  });
  await collab.close();
} finally {
  await local.close().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
