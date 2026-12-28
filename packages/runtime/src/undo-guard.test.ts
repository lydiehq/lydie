import { expect, test } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const ada = { type: "user", id: "ada" } as const;
const ben = { type: "user", id: "ben" } as const;
const later = { history: false };

function workspace(ports = createMemoryPorts()) {
  const now = new Date("2027-01-05T09:00:00.000Z");
  return { ports, runtime: createRuntime({ ...ports, actor: ada, clock: { now: () => now } }) };
}

const failure = async (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: Error) => error.message,
  );

test("letters typed as one step are not undone over a rename that came between them", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  const type = (title: string) =>
    runtime.execute("doc.rename", { id, title }, { coalesce: "title" });
  await type("M");
  await runtime.as(ben, "*", later).doc.rename({ id, title: "Ben's" });
  await type("Mi");
  expect(await failure(runtime.history.undo())).toBe(
    'Cannot undo "Rename a document": the title was changed again since',
  );
  expect(ports.state.docs.get(id)?.title).toBe("Mi");
});

test("a server refuses an undo made without knowing of a newer title, and takes it from an older app", async () => {
  const client = workspace();
  const server = workspace();
  const { id } = await client.runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  await client.runtime.ops.doc.rename({ id, title: "Second" });
  const upload = async (from: number) => {
    for (const { operation, input } of client.ports.state.oplog.slice(from))
      await server.runtime.execute(operation as "doc.rename", input as never, {
        replay: true,
        ...later,
      });
  };
  await upload(0);
  await server.runtime.as(ben).doc.rename({ id, title: "Ben's" });
  await client.runtime.history.undo();
  expect(await failure(upload(2))).toBe("the title was changed again since");
  expect(server.ports.state.docs.get(id)?.title).toBe("Ben's");

  const { undo: _, ...old } = client.ports.state.oplog[2]!.input as Record<string, unknown>;
  await server.runtime.execute("doc.rename", old as never, { replay: true });
  expect(server.ports.state.docs.get(id)?.title).toBe("First");
});

test("a step from a journal without what it left is undone as before", async () => {
  const { ports, runtime } = workspace();
  const agent = runtime.as({ type: "agent", id: "a", app: "x", onBehalfOf: "ada" }, "*", {
    sessionId: "s",
  });
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  await agent.doc.rename({ id, title: "Second" });
  for (const entry of ports.state.history) for (const step of entry.inverse ?? []) delete step.left;
  await runtime.ops.history.undoSession({ sessionId: "s" });
  expect(ports.state.docs.get(id)?.title).toBe("First");
});
