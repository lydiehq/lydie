import { beforeEach, describe, expect, test } from "bun:test";

import type { Actor } from "@lydie/contract";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";
import type { Runtime } from "./runtime.ts";

const W = "ws";
const actor: Actor = { type: "user", id: "ada" };
const id = (title: string) =>
  `01973200-0000-7000-8000-0000000000${title.charCodeAt(0).toString(16)}`;

let ports: ReturnType<typeof createMemoryPorts>;
let runtime: Runtime;

// A, B and C with one key, as two devices make them, between X and Z.
beforeEach(async () => {
  ports = createMemoryPorts();
  runtime = createRuntime({ ...ports, actor });
  for (const [title, sortKey] of Object.entries({ X: "a0", C: "a1", A: "a1", B: "a1", Z: "a2" }))
    await runtime.ops.doc.create({ workspaceId: W, id: id(title), title, sortKey });
});
const order = async (parentId?: string) =>
  (
    await runtime.ops.doc.listChildren({ workspaceId: W, ...(parentId ? { parentId } : {}) })
  ).entries
    .map((page) => page.title)
    .join("");
const move = (title: string, slot: { after?: string; before?: string }) =>
  runtime.ops.doc.move({
    id: id(title),
    parentId: null,
    ...(slot.after ? { afterId: id(slot.after) } : {}),
    ...(slot.before ? { beforeId: id(slot.before) } : {}),
  });

test("a page made without a place looks no page up by an empty id", async () => {
  // Postgres refuses one: an id there is a uuid.
  const { db } = ports;
  const strict: typeof db = {
    ...db,
    write: (fn) =>
      db.write((tx) => {
        const { get } = tx.docs;
        tx.docs.get = (docId) => {
          if (docId === "") throw new Error("invalid input syntax for type uuid");
          return get.call(tx.docs, docId);
        };
        return fn(tx);
      }),
  };
  const page = await createRuntime({ ...ports, db: strict, actor }).ops.doc.create({
    workspaceId: W,
    title: "New",
  });
  expect(page.title).toBe("New");
});

describe("a page put among siblings with one sort key (LYD-780)", () => {
  test.each([
    ["Z", { after: "A" }, "XAZBC"],
    ["X", { after: "A" }, "AXBCZ"],
    ["Z", { before: "B" }, "XAZBC"],
    ["Z", { after: "A", before: "B" }, "XAZBC"],
    ["Z", { after: "B", before: "C" }, "XABZC"],
    ["Z", { before: "A" }, "XZABC"],
    ["X", { after: "C" }, "ABCXZ"],
    // One of them.
    ["C", { after: "A" }, "XACBZ"],
    ["C", { before: "A" }, "XCABZ"],
    ["A", { after: "B" }, "XBACZ"],
    ["A", { before: "C" }, "XBACZ"],
    ["B", { after: "C" }, "XACBZ"],
  ] as const)("%s %o", async (title, slot, expected) => {
    expect(await order()).toBe("XABCZ");
    await move(title, slot);
    expect(await order()).toBe(expected);
    await runtime.history.undo();
    expect(await order()).toBe("XABCZ");
    await runtime.history.redo();
    expect(await order()).toBe(expected);
  });

  test("one that is there already is not moved", async () => {
    const before = structuredClone(ports.state.docs);
    await move("B", { after: "A" });
    await move("B", { before: "C" });
    expect(ports.state.docs).toEqual(before);
  });

  test("once apart they stay apart, and what follows needs no other key", async () => {
    await move("Z", { after: "A" });
    await move("X", { before: "C" });
    expect(await order()).toBe("AZBXC");
    expect(new Set([...ports.state.docs.values()].map((d) => d.sortKey)).size).toBe(5);
  });

  test("a new page and a new collection go there too", async () => {
    const at = { workspaceId: W, afterId: id("A") };
    await runtime.ops.doc.create({ ...at, title: "N" });
    expect(await order()).toBe("XANBCZ");
    await runtime.ops.database.create({ ...at, title: "D" });
    expect(await order()).toBe("XADNBCZ");
    await runtime.history.undo();
    await runtime.history.undo();
    expect(await order()).toBe("XABCZ");
  });

  test("the ones that made room were not edited, and an undo of their own move still works", async () => {
    await move("B", { after: "Z" });
    await runtime.ops.doc.move({ id: id("B"), parentId: null, sortKey: "a1" });
    const ben = runtime.as({ type: "user", id: "ben" }, "*", { history: false });
    await ben.doc.move({ id: id("Z"), parentId: null, afterId: id("A") });
    expect(await order()).toBe("XAZBC");
    expect(ports.state.docs.get(id("C"))).toMatchObject({ updatedBy: "ada" });
    await runtime.history.undo();
    expect(await order()).toBe("XAZCB");
  });

  // What a device uploads, on a server where one of them has been moved since.
  test("the keys it gave are sent, and leave alone who has moved since", async () => {
    await move("Z", { after: "A" });
    const { operation, input } = ports.state.oplog.at(-1)!;
    expect(input).toMatchObject({ siblings: [{ id: id("B"), from: "a1" }, { id: id("C") }] });
    const server = createMemoryPorts();
    const there = createRuntime({ ...server, actor });
    for (const [title, sortKey] of Object.entries({ X: "a0", A: "a1", B: "a1", C: "Zz", Z: "a2" }))
      await there.ops.doc.create({ workspaceId: W, id: id(title), title, sortKey });
    await there.execute(operation as "doc.move", input as never, { replay: true });
    const { entries } = await there.ops.doc.listChildren({ workspaceId: W });
    expect(entries.map((page) => page.title).join("")).toBe("CXAZB");
  });

  test("one this person may not edit keeps its key, and nothing passes it", async () => {
    const { db } = ports;
    const editable = async (ids: readonly string[]) => new Set(ids.filter((i) => i !== id("B")));
    const guarded = createRuntime({
      ...ports,
      actor,
      db: {
        ...db,
        write: (fn) => db.write((tx) => fn({ ...tx, docs: { ...tx.docs, editable } })),
      },
    });
    await guarded.ops.doc.move({ id: id("Z"), parentId: null, afterId: id("A") });
    expect(await order()).toBe("XABZC");
    expect(ports.state.docs.get(id("B"))!.sortKey).toBe("a1");
  });
});

test("rows, properties and views with one key make room as pages do", async () => {
  const { ops } = runtime;
  const { database } = await ops.database.create({ workspaceId: W, title: "Tasks" });
  const databaseId = database.id;
  for (const title of ["P", "Q", "R"]) {
    const at = { sortKey: "b00", id: id(title) };
    await ops.doc.create({ workspaceId: W, parentId: databaseId, title, ...at });
  }
  await ops.database.moveRow({ rowId: id("R"), afterId: id("P") });
  expect(await order(databaseId)).toBe("PRQ");

  for (const name of ["E", "F", "G"]) {
    await ops.database.addProperty({
      databaseId,
      id: id(name),
      name,
      type: "text",
      sortKey: "b00",
    });
    const view = `${id(name).slice(0, -2)}${name === "E" ? "a1" : name === "F" ? "a2" : "a3"}`;
    await ops.database.createView({ databaseId, id: view, name, type: "list", sortKey: "b00" });
  }
  await ops.database.moveProperty({ id: id("G"), afterId: id("E") });
  const names = async () => {
    const { properties, views } = await ops.database.get({ id: databaseId });
    return [properties, views].map((all) => all.map((each) => each.name));
  };
  expect((await names())[0]).toEqual(["Name", "E", "G", "F"]);
  await ops.database.duplicateView({ id: `${id("E").slice(0, -2)}a1`, name: "H" });
  expect((await names())[1]).toEqual(["Table", "E", "H", "F", "G"]);
  await runtime.history.undo();
  await runtime.history.undo();
  expect(await names()).toEqual([
    ["Name", "E", "F", "G"],
    ["Table", "E", "F", "G"],
  ]);
});
