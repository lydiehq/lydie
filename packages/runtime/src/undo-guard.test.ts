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

test("a property or view someone else has changed stays with the template that made it", async () => {
  type Ops = ReturnType<ReturnType<typeof workspace>["runtime"]["as"]>["database"];
  const writes: Record<
    string,
    (ops: Ops, made: { property: string; view: string }) => Promise<unknown>
  > = {
    nothing: async () => {},
    property: (ops, { property }) => ops.renameProperty({ id: property, name: "Ben's" }),
    view: (ops, { view }) => ops.renameView({ id: view, name: "Ben's" }),
  };
  for (const [what, write] of Object.entries(writes)) {
    const { ports, runtime } = workspace();
    await runtime.ops.template.install({ workspaceId: "ws1", template: "reading-list" });
    const live = <T extends { deletedAt: string | null }>(rows: Iterable<T>) =>
      [...rows].filter(({ deletedAt }) => !deletedAt);
    const [property, view] = [
      live(ports.state.properties.values()).find(({ type }) => type !== "title")!.id,
      live(ports.state.views.values())[0]!.id,
    ];
    await write(runtime.as(ben, "*", later).database, { property, view });
    const said = await failure(runtime.history.undo());
    expect({ what, isRefused: said !== null }).toEqual({ what, isRefused: what !== "nothing" });
    expect(live(ports.state.docs.values()).length > 0).toBe(what !== "nothing");
  }
});

test("a property may be called as anything the guard looks at", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Mine" });
  const names = ["whole", "there", "title", "parentId", "a b", "a|b", "a number ", `${id} title`];
  await runtime.ops.doc.setProperties({
    id,
    set: Object.fromEntries(names.map((name) => [name, 1])),
  });
  await runtime.history.undo();
  expect(ports.state.docs.get(id)?.properties).toEqual({});
  const bens = runtime.as(ben, "*", later).doc;
  for (const name of names)
    for (const theirs of [{ set: { [name]: 2 } }, { set: { [name]: null } }]) {
      await runtime.ops.doc.setProperties({ id, set: { [name]: 1 } });
      await bens.setProperties({ id, ...theirs });
      expect(await failure(runtime.history.undo())).toContain("a value was changed again since");
    }
});

test("an undo of several changes stops at one that someone else has taken back already", async () => {
  const { ports, runtime } = workspace();
  const [page, other] = [
    await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" }),
    await runtime.ops.doc.create({ workspaceId: "ws1", title: "Other" }),
  ];
  await runtime.transaction("Rename twice", async ({ doc }) => {
    await doc.rename({ id: page.id, title: "Second" });
    await doc.rename({ id: page.id, title: "Third" });
    await doc.setProperties({ id: other.id, set: { Points: 1, Status: "Todo" } });
    await doc.setProperties({ id: other.id, set: { Points: 2 } });
  });
  const bens = runtime.as(ben, "*", later).doc;
  await bens.rename({ id: page.id, title: "Second" });
  expect(await failure(runtime.history.undo())).toContain("the title was changed again since");
  expect(ports.state.docs.get(page.id)?.title).toBe("Second");
  expect(ports.state.docs.get(other.id)?.properties).toEqual({ Points: 2, Status: "Todo" });
});

test("a page comes back from the trash also when what it was in is there by now", async () => {
  const { ports, runtime } = workspace();
  const around = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Around" });
  const { id } = await runtime.ops.doc.create({
    workspaceId: "ws1",
    title: "Mine",
    parentId: around.id,
  });
  await runtime.ops.doc.delete({ id });
  await runtime.as(ben, "*", later).doc.delete({ id: around.id });
  await runtime.history.undo();
  expect(ports.state.docs.get(id)).toMatchObject({ deletedAt: null, parentId: null });
});

test("a title its folder could not keep is someone else's when they put it back", async () => {
  const folder = { type: "system", id: "file-bridge" } as const;
  for (const isPutBack of [false, true]) {
    const { ports, runtime } = workspace();
    const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
    // Twice, so that what was tidied before says nothing of the last one.
    for (const title of ["a/b", "Second", "a/b"]) {
      await runtime.ops.doc.rename({ id, title });
      if (title === "a/b")
        await runtime.as(folder, "*", { ...later, tidies: true }).doc.rename({ id, title: "a b" });
    }
    if (isPutBack) await runtime.as(ben, "*", later).doc.rename({ id, title: "a/b" });
    const said = await failure(runtime.history.undo());
    expect(said !== null).toBe(isPutBack);
    expect(ports.state.docs.get(id)?.title).toBe(isPutBack ? "a/b" : "Second");
  }
});

test("a title that was tidied once is one's own again when it was not", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  await runtime.ops.doc.rename({ id, title: "a/b" });
  await runtime
    .as({ type: "system", id: "file-bridge" }, "*", { ...later, tidies: true })
    .doc.rename({ id, title: "a b" });
  await runtime.ops.doc.rename({ id, title: "a/b" });
  await runtime.history.undo();
  expect(ports.state.docs.get(id)?.title).toBe("a b");
  await runtime.history.undo();
  expect(ports.state.docs.get(id)?.title).toBe("First");
});

test("what someone else has put back is theirs for every undo that follows", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  const state = () => ports.state.docs.get(id)!;
  const bens = runtime.as(ben, "*", later).doc;
  for (const title of ["Second", "Third"]) await runtime.ops.doc.rename({ id, title });
  await bens.rename({ id, title: "Second" });
  // Nothing is left to undo of the last one.
  await runtime.history.undo();
  expect(await failure(runtime.history.undo())).toContain("the title was changed again since");
  expect(state().title).toBe("Second");
  // One that was refused leaves the others no more.
  for (const Points of [1, 2])
    await runtime.ops.doc.setProperties({ id, set: { Points, Status: `${Points}` } });
  await bens.setProperties({ id, set: { Points: 1, Status: "Ben's" } });
  for (let i = 0; i < 2; i++)
    expect(await failure(runtime.history.undo())).toContain("a value was changed again since");
  expect(state().properties).toEqual({ Points: 1, Status: "Ben's" });
  // Until I write there again.
  for (const title of ["Mine", "Mine again"]) await runtime.ops.doc.rename({ id, title });
  await runtime.history.undo();
  await runtime.history.undo();
  expect(state().title).toBe("Second");
});

test("an undo that was refused is not in the way of the rest", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({
    id: "01970000-0000-7000-8000-0000000000b1",
    workspaceId: "ws1",
    title: "A",
    markdown: "One",
  });
  await runtime.ops.doc.updateBody({ id, markdown: "Two" });
  await runtime.as(ben, "*", later).doc.setProperties({ id, set: { Status: "Ben's" } });
  await runtime.history.undo();
  expect(await failure(runtime.history.undo())).toContain("it was changed again since");
  await runtime.history.redo();
  expect(ports.state.bodies.get(id)?.markdown).toBe("Two");
});

test("all that was undone alone is done again, also what went with its page", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "A", markdown: "One" });
  await runtime.ops.doc.updateBody({ id, markdown: "Two" });
  const { database, views } = await runtime.ops.database.create({ workspaceId: "ws1", title: "B" });
  await runtime.ops.database.createView({ databaseId: database.id, name: "New", type: "list" });
  await runtime.ops.database.deleteView({ id: views[0]!.id });
  const { undoLabel } = runtime.history.state();
  for (let round = 0; round < 2; round++) {
    while (runtime.history.canUndo()) await runtime.history.undo();
    while (runtime.history.canRedo()) await runtime.history.redo();
  }
  expect(runtime.history.state().undoLabel).toBe(undoLabel);
  expect((await runtime.ops.doc.get({ id })).body?.markdown).toBe("Two");
  expect(ports.state.views.get(views[0]!.id)?.deletedAt).not.toBeNull();
});

test("a value someone else has cleared is not the one that was left", async () => {
  const { runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Mine" });
  await runtime.ops.doc.setProperties({ id, set: { Points: 3 } });
  await runtime.as(ben, "*", later).doc.setProperties({ id, set: { Points: null } });
  expect(await failure(runtime.history.undo())).toContain("a value was changed again since");
});

test("an undo writes nothing its change did not write", async () => {
  const { ports, runtime } = workspace();
  const { id } = await runtime.ops.doc.create({ workspaceId: "ws1", title: "First" });
  await runtime.ops.doc.rename({ id, title: "Second" });
  // As of an operation whose inverse says more than it did.
  const step = ports.state.history.at(-1)!.inverse![0]!;
  expect(step.left!.at).toHaveProperty("documents.title");
  const inverse = [{ ...step, left: { ...step.left!, at: {} } }];
  runtime.history.record({ id: "x", label: "Rename", scope: "x", inverse, entryIds: [], at: 0 });
  expect(await failure(runtime.history.undo("x"))).toContain("the title was changed again since");
  expect(ports.state.docs.get(id)?.title).toBe("Second");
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
