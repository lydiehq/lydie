import { describe, expect, it } from "bun:test";

import { LydieError, ownedId } from "@lydie/contract";
import type { OwnedPlanInput } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";

const WS = "01JWORKSPACE0000000000000A";
const OWNER = { plugin: "tasks", key: "tasks" };
const PLAN: OwnedPlanInput = {
  title: "Tasks",
  properties: [
    { role: "status", name: "Status", type: "status" },
    { role: "due", name: "Due", type: "date", key: "due" },
  ],
};

function setup() {
  const ports = createMemoryPorts();
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u" } });
  const ensure = () =>
    runtime.ops.database.ensureOwned({ workspaceId: WS, owner: OWNER, plan: PLAN });
  return { ports, runtime, ensure };
}

async function refused(run: Promise<unknown>): Promise<LydieError> {
  const error = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LydieError);
  return error as LydieError;
}

describe("owned databases (LYD-712)", () => {
  it("creates the database once, with ids derived from the workspace and its roles bound", async () => {
    const { runtime, ensure } = setup();
    const first = await ensure();
    expect(first.state).toBe("created");
    const { database, properties } = first.definition;
    expect(database.id).toBe(ownedId(WS, OWNER, "database"));
    const due = properties.find((p) => p.name === "Due")!;
    const status = properties.find((p) => p.name === "Status")!;
    expect(due).toMatchObject({ id: ownedId(WS, OWNER, "role:due"), key: "due", type: "date" });
    expect(database.config.owner).toEqual({
      ...OWNER,
      roles: { status: status.id, due: due.id },
      hidden: true,
    });
    expect((await runtime.ops.doc.get({ id: database.id })).document.title).toBe("Tasks");

    const second = await ensure();
    expect(second.state).toBe("found");
    expect(second.definition).toEqual(first.definition);
    const { databases } = await runtime.ops.database.list({ workspaceId: WS });
    expect(databases.map((d) => d.id)).toEqual([database.id]);
  });

  it("finds it by its owner after it is renamed and moved", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    const parent = await runtime.ops.doc.create({ workspaceId: WS, title: "Work" });
    await runtime.ops.doc.rename({ id: definition.database.id, title: "Opgaver" });
    await runtime.ops.doc.move({ id: definition.database.id, parentId: parent.id });
    const again = await ensure();
    expect(again.state).toBe("found");
    expect(again.definition.database.id).toBe(definition.database.id);
  });

  it("adopts a database someone marked, and adds what its roles lack", async () => {
    const { runtime, ensure } = setup();
    const mine = await runtime.ops.database.create({ workspaceId: WS, title: "My todo" });
    const when = await runtime.ops.database.addProperty({
      databaseId: mine.database.id,
      name: "When",
      type: "date",
      key: "due",
    });
    await runtime.ops.database.setOwner({
      id: mine.database.id,
      owner: { ...OWNER, roles: { due: when.id }, hidden: false },
    });
    const { state, definition } = await ensure();
    expect(state).toBe("found");
    expect(definition.database.id).toBe(mine.database.id);
    const status = definition.properties.find((p) => p.type === "status")!;
    expect(definition.database.config.owner).toEqual({
      ...OWNER,
      roles: { due: when.id, status: status.id },
      hidden: false,
    });
    expect(definition.properties.filter((p) => p.type === "date")).toHaveLength(1);
  });

  it("returns one in the trash as trashed and makes no second", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    await runtime.ops.doc.delete({ id: definition.database.id });
    const trashed = await ensure();
    expect(trashed.state).toBe("trashed");
    expect(trashed.definition.database.id).toBe(definition.database.id);
    await runtime.ops.doc.restore({ id: definition.database.id });
    expect((await ensure()).state).toBe("found");
  });

  it("marks the derived database again when its owner was erased", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    const id = definition.database.id;
    await runtime.ops.database.setOwner({ id, owner: null });
    const again = await ensure();
    expect(again.state).toBe("found");
    expect(again.definition.database.id).toBe(id);
    expect(again.definition.database.config.owner?.roles).toEqual(
      definition.database.config.owner!.roles,
    );
  });

  it("refuses to delete or retype a property the plugin reads, and to stop being a database", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    const id = definition.database.id;
    const due = definition.database.config.owner!.roles.due!;

    expect((await refused(runtime.ops.database.deleteProperty({ id: due }))).code).toBe(
      "forbidden",
    );
    expect(
      (await refused(runtime.ops.database.changePropertyType({ id: due, type: "text" }))).code,
    ).toBe("forbidden");
    expect((await refused(runtime.ops.database.delete({ id }))).code).toBe("forbidden");
    expect(
      (await refused(runtime.ops.database.changeSchema({ databaseId: id, remove: ["Due"] }))).code,
    ).toBe("forbidden");

    await runtime.ops.database.renameProperty({ id: due, name: "Forfald" });
    const extra = await runtime.ops.database.addProperty({
      databaseId: id,
      name: "Energy",
      type: "select",
    });
    await runtime.ops.database.deleteProperty({ id: extra.id });
    const row = await runtime.ops.database.createRow({ databaseId: id, title: "Buy milk" });
    await runtime.ops.database.deleteRows({ databaseId: id, rowIds: [row.id] });

    await runtime.ops.database.setOwner({ id, owner: null });
    await runtime.ops.database.deleteProperty({ id: due });
    await runtime.ops.database.delete({ id });
  });

  it("puts a bound property back when the folder's file lost it", async () => {
    const { ports, runtime, ensure } = setup();
    const { definition } = await ensure();
    const id = definition.database.id;
    const due = definition.database.config.owner!.roles.due!;
    const bridge = createRuntime({ ...ports, actor: { type: "system", id: "file-bridge" } });
    await bridge.ops.database.deleteProperty({ id: due });

    const repaired = await ensure();
    expect(repaired.state).toBe("found");
    expect(repaired.definition.database.config.owner!.roles.due).toBe(due);
    expect(repaired.definition.properties.some((p) => p.id === due)).toBe(true);
    expect((await runtime.ops.database.get({ id })).properties.some((p) => p.id === due)).toBe(
      true,
    );
  });

  it("rejects a role that names a property of another database", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    const other = await runtime.ops.database.create({ workspaceId: WS, title: "Other" });
    const error = await refused(
      runtime.ops.database.setOwner({
        id: other.database.id,
        owner: {
          ...OWNER,
          key: "other",
          roles: { due: definition.database.config.owner!.roles.due! },
        },
      }),
    );
    expect(error.code).toBe("invalid_input");
  });

  it("undoes its creation as one step", async () => {
    const { runtime, ensure } = setup();
    const { definition } = await ensure();
    expect(await runtime.history.undo()).toBe(true);
    const { databases } = await runtime.ops.database.list({ workspaceId: WS });
    expect(databases).toEqual([]);
    expect(
      (await runtime.ops.doc.get({ id: definition.database.id })).document.deletedAt,
    ).not.toBeNull();
  });
});
