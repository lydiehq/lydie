// A step undone by its name (`ExecuteOptions.step`), whatever was done since.
import { expect, test } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const ada = { type: "user", id: "ada" } as const;
const WS = { workspaceId: "ws1" };

function workspace() {
  const ports = createMemoryPorts();
  const now = new Date("2027-01-05T09:00:00.000Z");
  const runtime = createRuntime({ ...ports, actor: ada, clock: { now: () => now } });
  const page = async (title: string) => (await runtime.ops.doc.create({ ...WS, title })).id;
  const isTrashed = (id: string) => ports.state.docs.get(id)!.deletedAt !== null;
  return { ports, runtime, page, isTrashed };
}

const failure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: Error) => error.message,
  );

test("a step that makes or restores something takes no name, and does not happen", async () => {
  const { ports, runtime, page } = workspace();
  const named = { step: "toast-1" };
  const refused = "A step that makes or restores something cannot be undone by name";
  expect(await failure(runtime.execute("doc.create", { ...WS, title: "New" }, named))).toBe(
    refused,
  );
  expect(ports.state.docs.size).toBe(0);
  const id = await page("Old");
  await runtime.ops.doc.delete({ id });
  expect(await failure(runtime.execute("doc.restore", { id }, named))).toBe(refused);
  const both = runtime.transaction(
    "Move into a new page",
    async (ops) => {
      const { id: parentId } = await ops.doc.create({ ...WS, title: "Around" });
      await ops.doc.restore({ id });
      await ops.doc.move({ id, parentId });
    },
    named,
  );
  expect(await failure(both)).toBe(refused);
  expect(ports.state.docs.size).toBe(1);
});

test("a move keeps its name when a rule made a page of it, which goes unless it was used since", async () => {
  for (const isUsed of [false, true]) {
    const { ports, runtime, page, isTrashed } = workspace();
    const { database } = await runtime.ops.database.create({ ...WS, title: "Tasks" });
    await runtime.ops.database.update({
      id: database.id,
      automations: [
        {
          id: "00000000-0000-7000-d000-000000000001",
          name: "Follow up",
          trigger: { type: "pageAdded" },
          actions: [{ type: "addPage", databaseId: database.id, title: "By the rule" }],
        },
      ],
    });
    const id = await page("Card");
    const other = await page("Other");
    await runtime.execute("doc.move", { id, parentId: database.id }, { step: "toast-1" });
    const made = [...ports.state.docs.values()].find((doc) => doc.title === "By the rule")!.id;
    if (isUsed) await runtime.ops.doc.move({ id: other, parentId: made });
    expect(await failure(runtime.history.undo("default", "toast-1"))).toBe(
      isUsed ? 'Cannot undo "Move a document": it was changed again since' : null,
    );
    expect(isTrashed(made)).toBe(!isUsed);
    expect(isTrashed(other)).toBe(false);
  }
});

test("a page trashed again since stays in the trash", async () => {
  const { runtime, page, isTrashed } = workspace();
  const id = await page("Page");
  await runtime.execute("doc.delete", { id }, { step: "toast-1" });
  await runtime.ops.doc.restore({ id });
  await runtime.ops.doc.delete({ id });
  expect(await failure(runtime.history.undo("default", "toast-1"))).toContain(
    "changed again since",
  );
  expect(isTrashed(id)).toBe(true);
});

test("a named step stands alone, whatever it could join", async () => {
  const { ports, runtime, page } = workspace();
  const id = await page("First");
  const type = (title: string, step?: string) =>
    runtime.execute("doc.rename", { id, title }, { coalesce: "title", ...(step ? { step } : {}) });
  await type("Second");
  await type("Third", "toast-1");
  expect(await runtime.history.undo("default", "toast-1")).toBe(true);
  expect(ports.state.docs.get(id)?.title).toBe("Second");
  await type("Fourth", "toast-2");
  await type("Fifth");
  await runtime.history.undo();
  expect(ports.state.docs.get(id)?.title).toBe("Fourth");
  expect(await runtime.history.undo("default", "toast-2")).toBe(true);
  expect(ports.state.docs.get(id)?.title).toBe("Second");
});
