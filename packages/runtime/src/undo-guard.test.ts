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

test("a page someone else wrote in stays, also when an earlier step of the undo writes it", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.transaction("Make a page", async (ops) => {
    const page = await ops.doc.create({ workspaceId: "ws1", title: "First" });
    return ops.doc.rename({ id: page.id, title: "Second" });
  });
  await runtime.as(ben, "*", later).doc.setProperties({ id, set: { Status: "Done" } });
  expect(await failure(runtime.history.undo())).toBe(
    'Cannot undo "Make a page": it was changed again since',
  );
  expect(ports.state.docs.get(id)).toMatchObject({ title: "Second", deletedAt: null });
});

test("what someone else wrote on my page stays, also when I have written there since", async () => {
  type Write = (id: string, runtime: ReturnType<typeof workspace>["runtime"]) => Promise<unknown>;
  const since: Record<string, Write> = {
    "moved it": async (id, { ops }) => {
      const around = await ops.doc.create({ workspaceId: "ws1", title: "Around" });
      return ops.doc.move({ id, parentId: around.id });
    },
    "typed in it": (id, { execute }) =>
      execute("doc.updateBody", { id, markdown: "Mine" }, { history: false }),
  };
  for (const [what, write] of Object.entries(since)) {
    const { ports, runtime } = workspace();
    const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Mine" });
    await runtime.as(ben, "*", later).doc.setProperties({ id, set: { Status: "Ben's" } });
    await write(id, runtime);
    while (runtime.history.state().undoLabel !== "Create a document") await runtime.history.undo();
    // The page around it was made since, and goes first.
    if (what === "moved it") await runtime.history.undo();
    const said = await failure(runtime.history.undo());
    expect({ what, said }).toEqual({
      what,
      said: 'Cannot undo "Create a document": it was changed again since',
    });
    expect(ports.state.docs.get(id)).toMatchObject({
      deletedAt: null,
      properties: { Status: "Ben's" },
    });
  }
});

test("a page someone else wrote on can still be trashed, brought back and trashed again", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime
    .as(ben, "*", later)
    .doc.create({ workspaceId: "ws1", title: "Ben's" });
  await runtime.ops.doc.rename({ id, title: "Mine" });
  await runtime.ops.doc.delete({ id });
  for (const isTrashed of [false, true, false]) {
    await runtime.history[isTrashed ? "redo" : "undo"]();
    expect(ports.state.docs.get(id)!.deletedAt !== null).toBe(isTrashed);
  }
  await runtime.history.undo();
  expect(ports.state.docs.get(id)?.title).toBe("Ben's");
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

const at = (time: string) => ({ now: () => new Date(time) });
// What a device sends, applied by a server whose clock says something else.
async function deviceAndServer(serverTime: string) {
  const device = createMemoryPorts();
  const server = createMemoryPorts();
  const mine = createRuntime({ ...device, actor: ada, clock: at("2027-01-05T09:00:00.000Z") });
  const core = createRuntime({ ...server, actor: ada, clock: at(serverTime) });
  let sent = 0;
  const upload = async () => {
    const { oplog } = device.state;
    for (; sent < oplog.length; sent++) {
      const { operation, input } = oplog[sent]!;
      await core.execute(operation as "doc.rename", input as never, { replay: true, ...later });
    }
  };
  // Rows both had before, made by the server's clock.
  const { database } = await mine.ops.database.create({ workspaceId: "ws1", title: "Tasks" });
  await mine.ops.database.createRow({ databaseId: database.id, title: "Old" });
  await upload();
  for (const { state } of [device, server])
    for (const [id, doc] of state.docs)
      state.docs.set(id, { ...doc, createdAt: "2027-01-05T08:00:00.000Z" });
  return { server, mine, core, upload, databaseId: database.id };
}

test.each(["2027-01-04T09:00:00.000Z", "2027-01-05T09:00:00.000Z", "2027-01-06T09:00:00.000Z"])(
  "the numbers of a new ID property can be taken back whatever the server's clock says (%s)",
  async (serverTime) => {
    const { mine, server, upload, databaseId } = await deviceAndServer(serverTime);
    await mine.ops.database.createRow({ databaseId, title: "New" });
    await mine.ops.database.addProperty({ databaseId, name: "ID", type: "uniqueId" });
    await upload();
    await mine.history.undo();
    expect(await failure(upload())).toBeNull();
    expect([...server.state.docs.values()].flatMap((d) => Object.keys(d.properties))).toEqual([]);
  },
);

test("they can be taken back where the server knew of a row the device did not", async () => {
  const time = "2027-01-05T09:00:00.000Z";
  const { mine, core, server, upload, databaseId } = await deviceAndServer(time);
  await core.as(ben, "*", later).database.createRow({ databaseId, title: "Ben's" });
  for (const [id, doc] of server.state.docs)
    if (doc.title === "Ben's")
      server.state.docs.set(id, { ...doc, createdAt: "2027-01-05T07:00:00.000Z" });
  await mine.ops.database.addProperty({ databaseId, name: "ID", type: "uniqueId" });
  await upload();
  await mine.history.undo();
  expect(await failure(upload())).toBeNull();
});

test("numbers do not go over a date someone else has given since", async () => {
  const { runtime, ports } = workspace();
  const { database } = await runtime.ops.database.create({ workspaceId: "ws1", title: "Tasks" });
  const databaseId = database.id;
  const { id } = await runtime.ops.database.addProperty({ databaseId, name: "Due", type: "date" });
  const row = await runtime.ops.database.createRow({
    databaseId,
    title: "Row",
    values: { [id]: "2027-01-01" },
  });
  await runtime.ops.database.changePropertyType({ id, type: "uniqueId" });
  await runtime.history.undo();
  expect(ports.state.docs.get(row.id)?.properties).toEqual({ Due: "2027-01-01" });
  await runtime
    .as(ben, "*", later)
    .database.setValues({ databaseId, updates: [{ rowId: row.id, set: { [id]: "2027-02-02" } }] });
  expect(await failure(runtime.history.redo())).toContain("changed again since");
  expect(ports.state.docs.get(row.id)?.properties).toEqual({ Due: "2027-02-02" });
});

test("an undo sets off no automation, on the server either", async () => {
  const { mine, server, upload, databaseId } = await deviceAndServer("2027-01-05T09:00:00.000Z");
  await mine.ops.database.update({
    id: databaseId,
    automations: [
      {
        id: "00000000-0000-7000-d000-000000000001",
        name: "Follow up",
        trigger: { type: "pageAdded" },
        actions: [{ type: "addPage", databaseId, title: "Made by the rule" }],
      },
    ],
  });
  const row = [...server.state.docs.values()].find((doc) => doc.title === "Old")!;
  await mine.ops.doc.move({ id: row.id, parentId: null });
  await mine.history.undo();
  // As rows from before templates are stored.
  for (const [id, { config, ...database }] of server.state.databases) {
    const { templateIds: _, ...old } = config;
    server.state.databases.set(id, { ...database, config: old as typeof config });
  }
  expect(await failure(upload())).toBeNull();
  expect([...server.state.docs.values()].map((doc) => doc.title).sort()).toEqual(["Old", "Tasks"]);
});
