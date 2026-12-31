import { expect, test } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const W = "ws1";
const start = () => {
  const ports = createMemoryPorts();
  return { ports, runtime: createRuntime({ ...ports, actor: { type: "user", id: "ada" } }) };
};

// What every object has by these names is not a page's value.
for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
  test(`a page's property may be called ${name}`, async () => {
    const { ports, runtime } = start();
    const { ops, history } = runtime;
    const { id } = await ops.doc.create({ workspaceId: W, title: "Page" });
    const value = () => ports.state.docs.get(id)!.properties;
    expect((await ops.doc.setProperties({ id, unset: [name] })).properties).toEqual({});
    await ops.doc.setProperties({ id, set: { [name]: 1 } });
    await ops.doc.setProperties({ id, set: { [name]: 2 } });
    await history.undo();
    expect(value()).toEqual({ [name]: 1 });
    await history.undo();
    expect(value()).toEqual({});
    await history.redo();
    expect(value()).toEqual({ [name]: 1 });
  });

  test(`a collection's property may be called ${name}`, async () => {
    const { ports, runtime } = start();
    const { ops, history } = runtime;
    const { database, views } = await ops.database.create({ workspaceId: W, title: "Tasks" });
    const { id, key } = await ops.database.addProperty({
      databaseId: database.id,
      name,
      type: "text",
    });
    expect(key).toBe(name);
    const row = async (title: string, values = {}) =>
      (await ops.database.createRow({ databaseId: database.id, title, values })).id;
    const [empty, full] = [await row("Empty"), await row("Full", { [id]: name })];
    await ops.database.updateView({ id: views[0]!.id, config: { groupBy: { propertyId: id } } });
    const { groups } = await ops.database.query({ databaseId: database.id, viewId: views[0]!.id });
    expect(groups.map((group) => [group.key, group.count])).toEqual([
      [name, 1],
      [null, 1],
    ]);
    const said = await ops.database.addProperty({
      databaseId: database.id,
      name: "Said",
      type: "formula",
      config: { expression: `note["${name}"]` },
    });
    const { rows } = await ops.database.query({ databaseId: database.id, viewId: views[0]!.id });
    expect(rows.map((each) => [each.title, each.computed[said.id] ?? null])).toEqual([
      ["Full", name],
      ["Empty", null],
    ]);
    await ops.database.updateProperty({ id, key: "Other" });
    expect(ports.state.docs.get(full)!.properties).toEqual({ Other: name });
    expect(ports.state.docs.get(empty)!.properties).toEqual({});
    await history.undo();
    expect(ports.state.docs.get(full)!.properties).toEqual({ [name]: name });
  });
}

test("a property called __proto__ gets a key that can hold a value", async () => {
  const { ports, runtime } = start();
  const { ops } = runtime;
  const { database } = await ops.database.create({ workspaceId: W, title: "Tasks" });
  const add = { databaseId: database.id, name: "__proto__", type: "text" } as const;
  const { id, name, key } = await ops.database.addProperty(add);
  expect([name, key]).toEqual(["__proto__", "__proto__ 2"]);
  const row = await ops.database.createRow({
    databaseId: database.id,
    title: "Row",
    values: { [id]: "x" },
  });
  expect(ports.state.docs.get(row.id)!.properties).toEqual({ "__proto__ 2": "x" });
  await expect(ops.database.addProperty({ ...add, key: "__proto__" })).rejects.toThrow("__proto__");
});
