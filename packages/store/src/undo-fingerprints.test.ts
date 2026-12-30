import { afterEach, expect, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";
import { asPostgres } from "@lydie/runtime/conformance/fuzz";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { closeTestStores, openTestStore, rejection } from "./test-utils.ts";

afterEach(closeTestStores);

const W = "01970000-0000-7000-8000-000000000001";
const actor = { type: "user", id: "ada" } as const;

// A device on SQLite and a server that holds the same rows as Postgres does.
async function deviceAndServer() {
  const { store } = await openTestStore("synced");
  const device = createRuntime({ ...store.ports, actor });
  const ports = createMemoryPorts();
  const server = createRuntime({ ...ports, actor });
  await store.workspaces.put({ id: W, name: "Home" });
  ports.state.workspaces.set(W, {
    ...(await store.ports.db.read((tx) => tx.workspaces!.get(W)))!,
  });
  const upload = async () => {
    const sent = await store.oplog.list();
    for (const { operation, input } of sent) {
      await server.execute(operation as "doc.create", input as never, {
        replay: true,
        history: false,
      });
      asPostgres(ports.state);
    }
    await store.oplog.remove(sent.map(({ id }) => id));
    return sent;
  };
  const { ops } = device;
  const page = await ops.doc.create({
    workspaceId: W,
    title: "Page",
    markdown: "The first, the second and some text.",
  });
  const other = await ops.doc.create({ workspaceId: W, title: "Other" });
  const { database, views } = await ops.database.create({ workspaceId: W, title: "Tasks" });
  const kind = await ops.database.addProperty({
    databaseId: database.id,
    name: "Kind",
    type: "select",
    config: { options: [{ name: "Bug" }, { name: "Idea" }] },
  });
  const size = await ops.database.addProperty({
    databaseId: database.id,
    name: "Size",
    type: "number",
  });
  const row = await ops.database.createRow({ databaseId: database.id, title: "Row" });
  const board = await ops.database.createView({
    databaseId: database.id,
    name: "Board",
    type: "table",
  });
  const thread = await ops.thread.create({
    documentId: page.id,
    kind: "comment",
    body: "Hm",
    quote: "some",
    suffix: " text",
  });
  await upload();
  return {
    device,
    server,
    ports,
    upload,
    page,
    other,
    database,
    kind,
    size,
    row,
    thread,
    board,
    views,
  };
}
type World = Awaited<ReturnType<typeof deviceAndServer>>;

const ODD = {
  whole: 1.0,
  half: 0.5,
  none: -0,
  huge: 1e21,
  day: "2026-12-28",
  moment: "2026-12-28T10:00:00.000Z",
  list: ["b", "a", "b"],
  letters: "é e\u0301 😀",
  empty: "",
  nothing: [],
  icon: null,
  "10": "ten",
  "9": "nine",
};

// Each kind of value an undo puts another over: how it is changed on the device, twice.
const kinds: Record<string, (world: World, value: "first" | "second") => Promise<unknown>> = {
  title: ({ device, page }, title) => device.ops.doc.rename({ id: page.id, title }),
  place: ({ device, page, other }, value) =>
    device.ops.doc.move({ id: page.id, parentId: value === "first" ? other.id : null }),
  properties: ({ device, page }, value) =>
    device.ops.doc.setProperties({
      id: page.id,
      set: value === "first" ? ODD : { ...ODD, whole: 2, list: ["a"], letters: "e", day: "" },
    }),
  "a row's values": ({ device, database, kind, size, row }, value) =>
    device.ops.database.setValues({
      databaseId: database.id,
      updates: [
        {
          rowId: row.id,
          set: value === "first" ? { [kind.id]: "Bug", [size.id]: 3 } : { [size.id]: 4.25 },
        },
      ],
    }),
  "a collection's settings": ({ device, database, kind }, value) =>
    device.ops.database.update({
      id: database.id,
      pageLayouts: {
        by: value === "first" ? kind.id : null,
        layouts: [{ id: "01970000-0000-7000-8000-0000000000aa", name: value }],
      },
    }),
  "a collection's owner": ({ device, database, kind, size }, value) =>
    device.ops.database.setOwner({
      id: database.id,
      owner: {
        plugin: "tasks",
        key: value,
        roles: value === "first" ? { a: kind.id, b: size.id } : {},
      },
    }),
  "a property's name": ({ device, kind }, name) =>
    device.ops.database.renameProperty({ id: kind.id, name }),
  "a property's place": ({ device, size, kind }, value) =>
    device.ops.database.moveProperty(
      value === "first" ? { id: size.id, beforeId: kind.id } : { id: size.id, afterId: kind.id },
    ),
  "a property's options": ({ device, kind }, name) =>
    device.ops.database.updateProperty({ id: kind.id, config: { options: [{ name }] } }),
  "a property's type": ({ device, size }, value) =>
    device.ops.database.changePropertyType({
      id: size.id,
      type: value === "first" ? "text" : "select",
    }),
  "a view's name": ({ device, board }, name) =>
    device.ops.database.renameView({ id: board.id, name }),
  "a view's place": ({ device, board, views }, value) =>
    device.ops.database.moveView(
      value === "first"
        ? { id: board.id, beforeId: views[0]!.id }
        : { id: board.id, afterId: views[0]!.id },
    ),
  "a view's settings": ({ device, board, kind, size }, value) =>
    device.ops.database.updateView({
      id: board.id,
      type: value === "first" ? "board" : "list",
      config: {
        groupBy: { propertyId: kind.id },
        sorts: value === "first" ? [] : [{ propertyId: size.id }],
        columns: [{ propertyId: size.id, width: 200 }],
      },
    }),
  "a comment": ({ device, thread }, body) => device.ops.thread.edit({ id: thread.id, body }),
  "a comment's place": ({ device, thread }, quote) =>
    device.ops.thread.setAnchor({ id: thread.id, anchor: { quote, prefix: "", suffix: "" } }),
  "a comment's end": ({ device, thread }, value) =>
    device.ops.thread.resolve({ id: thread.id, resolved: value === "first" }),
  "the workspace's name": ({ device }, name) =>
    device.ops.workspace.rename({ workspaceId: W, name }),
};

test.each(Object.keys(kinds))("%s is the same on SQLite and Postgres", async (name) => {
  const world = await deviceAndServer();
  const { device, server, ports, upload } = world;
  await kinds[name]!(world, "first");
  await kinds[name]!(world, "second");
  await upload();

  await device.history.undo();
  await device.history.undo();
  const undone = await upload();
  const found = undone.map(({ input }) => (input as { undo?: { found?: string } }).undo?.found);
  expect(found.filter((value) => typeof value === "string").length).toBeGreaterThanOrEqual(2);

  // And no more than the same: over another value it is refused.
  await device.history.redo();
  await upload();
  const theirs = server.as(actor, "*", { history: false });
  const newer: World = { ...world, device: { ops: theirs } as unknown as World["device"] };
  await kinds[name]!(newer, "second");
  asPostgres(ports.state);
  await device.history.undo();
  expect(String(await rejection(upload()))).toContain("changed again since");
});
