import { createSession } from "../src/session.ts";
// What one queued change costs the server, alone and in a batch, against a running local core:
//   bun test/upload-cost.live.bench.ts
// The client sends up to 500 in one request and spends some 0.1 s on 3,000 of them
// (scripts/bench/long-tasks.ts); the server runs each in a transaction of its own.
import type { AppliedOperation } from "../src/types.ts";
import { makeOp, testUuid } from "./fake-core.ts";

const API = process.env.LYDIE_API_URL ?? "http://localhost:4100";
const stored = new Map<string, string>();
const session = createSession({
  baseUrl: API,
  version: "2026-11-12",
  secrets: {
    get: async (key) => stored.get(key) ?? null,
    set: async (key, value) => void stored.set(key, value),
    delete: async (key) => void stored.delete(key),
  },
});
const name = `Bench ${Date.now().toString(36)}`;
await session.signUp({
  email: `${name.replace(" ", "-").toLowerCase()}@example.com`,
  password: "password1234",
  name,
});
const { id: workspaceId } = await session.createWorkspace({ name });
const me = session.user()!.id;

const pages = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    makeOp(
      "doc.create",
      { workspaceId, id: testUuid(), parentId: null, teamspaceId: null, title: `Page ${i}` },
      me,
    ),
  );
async function send(operations: AppliedOperation[]) {
  const started = performance.now();
  const { results } = await session.api.post<{ results: { status: string }[] }>("/v1/sync/upload", {
    operations,
  });
  if (results.some(({ status }) => status !== "applied")) throw new Error("A change was refused");
  return performance.now() - started;
}

await send(pages(5));
console.log(`100 in one request: ${((await send(pages(100))) / 100).toFixed(1)} ms each`);
let alone = 0;
for (const page of pages(30)) alone += await send([page]);
console.log(`30 requests of one: ${(alone / 30).toFixed(1)} ms each`);
await session.signOut();
