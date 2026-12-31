import { afterEach, expect, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { queries } from "./queries.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

const W = "01970000-0000-7000-8000-000000000001";
const TASKS = {
  workspaceId: W,
  owner: { plugin: "tasks", key: "tasks" },
  plan: { title: "Tasks", properties: [{ role: "due", name: "Due", type: "date" }] },
} as const;

async function device(id: string) {
  const { store } = await openTestStore("synced");
  const actor = { type: "user", id } as const;
  const { ops } = createRuntime({ ...store.ports, actor });
  const { definition } = await ops.database.ensureOwned(TASKS as never);
  const databaseId = definition.database.id;
  await ops.database.createRow({ databaseId, title: `${id}'s task` });
  return { store, actor, ops, databaseId };
}

test("two members' devices each make a Tasks collection, and the server takes both", async () => {
  const devices = [await device("ada"), await device("ben")];
  const ports = createMemoryPorts();
  for (const { store, actor } of devices) {
    const server = createRuntime({ ...ports, actor });
    for (const { operation, input } of await store.oplog.list())
      await server.execute(operation as "doc.create", input as never, { replay: true });
  }
  const { docs, databases, properties } = ports.state;
  expect(databases.size).toBe(2);
  expect(properties.size).toBe(4);
  for (const { databaseId, actor } of devices)
    expect([...docs.values()].filter((d) => d.parentId === databaseId).map((d) => d.title)).toEqual(
      [`${actor.id}'s task`],
    );
});

test("the space sync brings says whose a collection is, not the marker", async () => {
  const { store, ops, databaseId } = await device("ada");
  const stands = (teamspaceId: string | null, ownerId: string | null) =>
    store.db.execute("UPDATE documents SET teamspace_id = ?, private_owner_id = ? WHERE id = ?", [
      teamspaceId,
      ownerId,
      databaseId,
    ]);
  const ensured = async () => {
    const { state, definition } = await ops.database.ensureOwned(TASKS as never);
    return [state, definition.database.id === databaseId];
  };
  expect(await ensured()).toEqual(["found", true]);
  await stands(null, "ada");
  expect(await ensured()).toEqual(["found", true]);
  const [listed] = await store.query(queries.databases(W));
  expect(listed).toMatchObject({ teamspaceId: null, privateOwnerId: "ada" });
  await stands("general", null);
  expect(await ensured()).toEqual(["created", false]);
});
