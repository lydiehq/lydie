import { expect, test } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const ada = { type: "user", id: "ada" } as const;
const ben = { type: "user", id: "ben" } as const;
const agent = { type: "agent", id: "a", app: "x", onBehalfOf: "ada" } as const;

const start = (ports: ReturnType<typeof createMemoryPorts>) =>
  createRuntime({ ...ports, actor: ada });
type Runtime = ReturnType<typeof start>;
type Session = ReturnType<Runtime["as"]>;

// An agent's session in the journal of an app that did not note what a change left, and what sync brought
// since: in the rows, and not in this device's journal.
async function upgraded<T>(
  before: (ops: Runtime["ops"]) => Promise<T>,
  session: (ops: Session, made: T) => Promise<unknown>,
  synced: (as: (who: typeof ben | typeof agent) => Session, made: T) => Promise<unknown>,
) {
  const ports = createMemoryPorts();
  const runtime = start(ports);
  const made = await before(runtime.ops);
  await session(runtime.as(agent, "*", { sessionId: "s" }), made);
  for (const { inverse } of ports.state.history) for (const step of inverse ?? []) delete step.left;
  await synced((who) => runtime.as(who, "*", { history: false }), made);
  ports.state.history = ports.state.history.filter(({ actor, sessionId }) =>
    actor.type === "user" ? actor.id === "ada" : sessionId === "s",
  );
  const { undoneIds, skipped } = await runtime.ops.history.undoSession({ sessionId: "s" });
  return {
    made,
    state: ports.state,
    undone: undoneIds.length,
    refused: skipped.map(({ operation, reason }) => [operation, reason]),
  };
}

const page = (ops: Runtime["ops"]) => ops.doc.create({ workspaceId: "ws1", title: "First" });
const collection = async (ops: Runtime["ops"]) => {
  const { database, views } = await ops.database.create({ workspaceId: "ws1", title: "Tasks" });
  const points = await ops.database.addProperty({
    databaseId: database.id,
    name: "Points",
    type: "number",
  });
  const rows = [];
  for (const title of ["One", "Two"])
    rows.push((await ops.database.createRow({ databaseId: database.id, title })).id);
  return { id: database.id, points: points.id, view: views[0]!.id, rows };
};

test("a session nobody wrote after is undone, all of it", async () => {
  const { made, state, undone, refused } = await upgraded(
    page,
    async ({ doc }, { id }) => {
      await doc.rename({ id, title: "Second" });
      await doc.rename({ id, title: "Third" });
      await doc.setProperties({ id, set: { Status: "Done" } });
      await doc.create({ workspaceId: "ws1", title: "Another" });
    },
    async () => {},
  );
  expect({ undone, refused }).toEqual({ undone: 4, refused: [] });
  expect(state.docs.get(made.id)).toMatchObject({ title: "First", properties: {} });
  expect(
    [...state.docs.values()].find(({ title }) => title === "Another")!.deletedAt,
  ).not.toBeNull();
});

test("what someone else wrote since is not replaced", async () => {
  const { made, state, undone, refused } = await upgraded(
    page,
    ({ doc }, { id }) => doc.rename({ id, title: "Second" }),
    (as, { id }) => as(ben).doc.rename({ id, title: "Ben's" }),
  );
  expect({ undone, refused }).toEqual({ undone: 0, refused: [["doc.rename", "conflict"]] });
  expect(state.docs.get(made.id)?.title).toBe("Ben's");
});

test("only what someone else wrote to is refused, and the rest of the session undone", async () => {
  const { made, state, undone, refused } = await upgraded(
    async (ops) => [await page(ops), await page(ops)] as const,
    async ({ doc }, pages) => {
      for (const { id } of pages) await doc.rename({ id, title: "Second" });
    },
    (as, [, { id }]) => as(ben).doc.rename({ id, title: "Ben's" }),
  );
  expect({ undone, refused }).toEqual({ undone: 1, refused: [["doc.rename", "conflict"]] });
  expect(made.map(({ id }) => state.docs.get(id)?.title)).toEqual(["First", "Ben's"]);
});

test("a page made in the session stays when someone else wrote in it or in one below it", async () => {
  for (const below of [false, true]) {
    let ids: string[] = [];
    const { state, refused } = await upgraded(
      async () => {},
      async ({ doc }) => {
        const top = await doc.create({ workspaceId: "ws1", title: "Top" });
        const inside = await doc.create({ workspaceId: "ws1", title: "In", parentId: top.id });
        ids = [top.id, inside.id];
      },
      (as) => as(ben).doc.setProperties({ id: ids[below ? 1 : 0]!, set: { Status: "Ben's" } }),
    );
    expect(refused).toContainEqual(["doc.create", "conflict"]);
    expect(state.docs.get(ids[0]!)?.deletedAt).toBeNull();
  }
});

test("rows, properties and views of a collection are looked at too", async () => {
  type Made = Awaited<ReturnType<typeof collection>>;
  type Write = (ops: Session, made: Made, name: string) => Promise<unknown>;
  const writes: Record<string, Write> = {
    "database.setValues": ({ database }, { id, rows, points }, name) =>
      database.setValues({ databaseId: id, rowIds: rows, set: { [points]: name.length } }),
    "database.renameProperty": ({ database }, { points }, name) =>
      database.renameProperty({ id: points, name }),
    "database.renameView": ({ database }, { view }, name) =>
      database.renameView({ id: view, name }),
  };
  for (const [operation, write] of Object.entries(writes)) {
    const quiet = await upgraded(
      collection,
      (ops, made) => write(ops, made, "Mine"),
      async () => {},
    );
    expect({ operation, refused: quiet.refused }).toEqual({ operation, refused: [] });
    const { refused } = await upgraded(
      collection,
      (ops, made) => write(ops, made, "Mine"),
      (as, made) => write(as(ben), made, "Ben's own"),
    );
    expect({ operation, refused }).toEqual({ operation, refused: [[operation, "conflict"]] });
  }
});

test("known limit: refused also when someone else wrote another field of the page", async () => {
  const { made, state, refused } = await upgraded(
    page,
    ({ doc }, { id }) => doc.rename({ id, title: "Second" }),
    (as, { id }) => as(ben).doc.setProperties({ id, set: { Status: "Ben's" } }),
  );
  expect(refused).toEqual([["doc.rename", "conflict"]]);
  expect(state.docs.get(made.id)?.title).toBe("Second");
});

test("known limit: missed when the author wrote after them on another device", async () => {
  const { made, state, refused } = await upgraded(
    page,
    ({ doc }, { id }) => doc.rename({ id, title: "Second" }),
    async (as, { id }) => {
      await as(ben).doc.rename({ id, title: "Ben's" });
      await as(agent).doc.setProperties({ id, set: { Status: "Mine" } });
    },
  );
  expect(refused).toEqual([]);
  expect(state.docs.get(made.id)?.title).toBe("First");
});

test("a change that was noted is still looked at by its value", async () => {
  const ports = createMemoryPorts();
  const runtime = start(ports);
  const { id } = await page(runtime.ops);
  await runtime.as(agent, "*", { sessionId: "s" }).doc.rename({ id, title: "Second" });
  await runtime
    .as(ben, "*", { history: false })
    .doc.setProperties({ id, set: { Status: "Ben's" } });
  expect((await runtime.ops.history.undoSession({ sessionId: "s" })).skipped).toEqual([]);
  expect(ports.state.docs.get(id)).toMatchObject({
    title: "First",
    properties: { Status: "Ben's" },
  });
});
