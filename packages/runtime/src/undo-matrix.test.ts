// Every kind of step an undo runs, and what someone else can have done meanwhile to what it writes or takes
// away: whether it is there, what is in it, where it is and in which order. Their work is there afterwards, also
// when the undo goes through.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const ada = { type: "user", id: "ada" } as const;
const ben = { type: "user", id: "ben" } as const;
const W = "ws1";

async function world() {
  const ports = createMemoryPorts();
  ports.state.workspaces.set(W, {
    id: W,
    name: "Home",
    slug: "home",
    image: null,
    createdAt: "2027-01-05T09:00:00.000Z",
    updatedAt: "2027-01-05T09:00:00.000Z",
  });
  let clock = Date.parse("2027-01-05T09:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: ada,
    clock: { now: () => new Date((clock += 1000)) },
  });
  const { ops } = runtime;
  // Mine, and not on the undo stack.
  const below = async (parentId: string) =>
    (
      await runtime
        .as(ada, "*", { history: false })
        .doc.create({ workspaceId: W, title: "Below", parentId })
    ).id;
  const page = async (title: string, parentId: string | null = null) =>
    (await ops.doc.create({ workspaceId: W, title, parentId, markdown: `Text of ${title}` })).id;
  const [a, b, c] = [await page("A"), await page("B"), await page("C")];
  const inA = await page("In A", a);
  const { database, views } = await ops.database.create({ workspaceId: W, title: "Tasks" });
  const db = database.id;
  const add = async (name: string, type: "number" | "select") =>
    (await ops.database.addProperty({ databaseId: db, name, type })).id;
  const [points, kind] = [await add("Points", "number"), await add("Kind", "select")];
  const board = (await ops.database.createView({ databaseId: db, name: "Board", type: "board" }))
    .id;
  const rows = [];
  for (const title of ["One", "Two"])
    rows.push(
      (await ops.database.createRow({ databaseId: db, title, values: { [points]: 1 } })).id,
    );
  const comment = (
    await ops.thread.create({ documentId: b, kind: "comment", body: "Hm", quote: "Text" })
  ).id;
  const file = (documentId: string) => ({
    workspaceId: W,
    documentId,
    filename: "map.png",
    contentType: "image/png",
    size: 3,
    sha256: "a".repeat(64),
  });
  const picture = (await ops.attachment.create(file(b))).id;
  return {
    ports,
    runtime,
    ops,
    ...{ a, b, c, inA, db, points, kind, board, comment, picture, below, file },
    table: views[0]!.id,
    row: rows[0]!,
    other: rows[1]!,
    made: "",
  };
}
type World = Awaited<ReturnType<typeof world>>;
type Do = (ops: World["ops"], w: World) => Promise<unknown>;

const config = async ({ ops, db }: World) => {
  const { database, properties, views } = await ops.database.get({ id: db });
  const part = <T extends { id: string; name: string; type: string; config: unknown }>({
    id,
    name,
    type,
    config,
  }: T) => ({ id, name, type, config });
  return {
    config: database.config,
    properties: properties.map((p) => ({ ...part(p), key: p.key })),
    views: views.map(part),
  };
};
const NEW_PROPERTY = "01970000-0000-7000-8000-0000000000a1";
const NEW_VIEW = "01970000-0000-7000-8000-0000000000a2";
const redefine: Do = async (ops, w) => {
  const definition = await config(w);
  return ops.database.setDefinition({
    id: w.db,
    definition: {
      ...definition,
      properties: [
        ...definition.properties.filter(({ id }) => id !== w.kind),
        { id: NEW_PROPERTY, name: "Due", type: "date", key: "Due", config: {} },
      ],
      views: [...definition.views, { id: NEW_VIEW, name: "New", type: "list", config: {} }],
    } as never,
  });
};
const make: Do = async (ops, w) => {
  w.made = (await ops.doc.create({ workspaceId: W, title: "Made" })).id;
};
const makeDatabase: Do = async (ops, w) => {
  w.made = (await ops.database.create({ workspaceId: W, title: "Made" })).database.id;
};
const view = (w: World) =>
  [...w.ports.state.views.values()].find((v) => v.databaseId === w.made)!.id;

// What I do, by the step that undoes it: what the other one does before I undo, and whether that is refused.
const CASES: Record<string, [mine: Do, theirs: Record<string, [Do, "refused" | "undone"]>][]> = {
  "doc.rename": [
    [
      (o, { a }) => o.doc.rename({ id: a, title: "Mine" }),
      {
        "contents: renames it": [(o, { a }) => o.doc.rename({ id: a, title: "Ben's" }), "refused"],
        "contents: writes in it": [
          (o, { a }) => o.doc.updateBody({ id: a, markdown: "Ben's" }),
          "undone",
        ],
        "existence: trashes it": [(o, { a }) => o.doc.delete({ id: a }), "refused"],
      },
    ],
  ],
  "doc.move": [
    [
      (o, { inA, b }) => o.doc.move({ id: inA, parentId: b }),
      {
        "parent: moves it on": [(o, { inA, c }) => o.doc.move({ id: inA, parentId: c }), "refused"],
        "parent: trashes where it was": [(o, { a }) => o.doc.delete({ id: a }), "refused"],
        "parent: moves where it was into it": [
          (o, { a, inA }) => o.doc.move({ id: a, parentId: inA }),
          "refused",
        ],
        "contents: renames it": [
          (o, { inA }) => o.doc.rename({ id: inA, title: "Ben's" }),
          "undone",
        ],
      },
    ],
    [
      (o, { a, c }) => o.doc.move({ id: a, parentId: null, afterId: c }),
      {
        "order: puts it elsewhere": [
          (o, { a, b }) => o.doc.move({ id: a, parentId: null, afterId: b }),
          "refused",
        ],
      },
    ],
  ],
  "doc.setProperties": [
    [
      (o, { a }) => o.doc.setProperties({ id: a, set: { Status: "Mine" } }),
      {
        "contents: another value": [
          (o, { a }) => o.doc.setProperties({ id: a, set: { Status: "Ben's" } }),
          "refused",
        ],
        "contents: none": [
          (o, { a }) => o.doc.setProperties({ id: a, unset: ["Status"] }),
          "undone",
        ],
        "contents: another property": [
          (o, { a }) => o.doc.setProperties({ id: a, set: { Due: "Ben's" } }),
          "undone",
        ],
      },
    ],
  ],
  "doc.updateBody": [
    [
      (o, { a }) => o.doc.updateBody({ id: a, markdown: "Mine" }),
      {
        "contents: writes in it": [
          (o, { a }) => o.doc.updateBody({ id: a, markdown: "Mine and Ben's" }),
          "refused",
        ],
      },
    ],
  ],
  "doc.delete": [
    [
      make,
      {
        "existence: trashes it": [(o, { made }) => o.doc.delete({ id: made }), "undone"],
        "contents: renames it": [
          (o, { made }) => o.doc.rename({ id: made, title: "B" }),
          "refused",
        ],
        "contents: writes in it": [
          (o, { made }) => o.doc.updateBody({ id: made, markdown: "B" }),
          "refused",
        ],
        "contents: a page": [
          (o, { made }) => o.doc.create({ workspaceId: W, title: "B", parentId: made }),
          "refused",
        ],
        "contents: a page moved there": [
          (o, { made, a }) => o.doc.move({ id: a, parentId: made }),
          "refused",
        ],
        "contents: a comment": [
          (o, { made }) => o.thread.create({ documentId: made, kind: "comment", body: "B" }),
          "refused",
        ],
        "contents: a file": [(o, { made, file }) => o.attachment.create(file(made)), "refused"],
        "contents: a comment in a page below": [
          async (_, w) => {
            const documentId = await w.below(w.made);
            await w.runtime
              .as(ben, "*", { history: false })
              .thread.create({ documentId, kind: "comment", body: "B" });
          },
          "refused",
        ],
        "contents: a property of a collection below": [
          async (_, w) => {
            const documentId = await w.below(w.made);
            await w.runtime
              .as(ada, "*", { history: false })
              .database.create({ workspaceId: W, documentId });
            await w.runtime
              .as(ben, "*", { history: false })
              .database.addProperty({ databaseId: documentId, name: "B", type: "text" });
          },
          "refused",
        ],
        "contents: a file in a page below": [
          async (_, w) => {
            const below = await w.below(w.made);
            await w.runtime.as(ben, "*", { history: false }).attachment.create(w.file(below));
          },
          "refused",
        ],
        "parent: moves it": [(o, { made, a }) => o.doc.move({ id: made, parentId: a }), "refused"],
      },
    ],
    [
      makeDatabase,
      {
        "contents: a property": [
          (o, { made }) => o.database.addProperty({ databaseId: made, name: "B", type: "text" }),
          "refused",
        ],
        "contents: a view renamed": [
          (o, w) => o.database.renameView({ id: view(w), name: "B" }),
          "refused",
        ],
        "contents: a row": [
          (o, { made }) => o.database.createRow({ databaseId: made, title: "B" }),
          "refused",
        ],
        "contents: a layout": [
          (o, { made }) =>
            o.database.update({
              id: made,
              pageLayouts: { by: null, layouts: [{ id: NEW_VIEW, name: "B" }] },
            }),
          "refused",
        ],
      },
    ],
  ],
  "doc.restore": [
    [
      (o, { inA }) => o.doc.delete({ id: inA }),
      {
        "parent: trashes it": [(o, { a }) => o.doc.delete({ id: a }), "undone"],
        "existence: brings it back and renames it": [
          async (o, { inA }) => {
            await o.doc.restore({ id: inA });
            await o.doc.rename({ id: inA, title: "Ben's" });
          },
          "undone",
        ],
        "existence: deletes it for good": [(o, { inA }) => o.doc.purge({ id: inA }), "refused"],
      },
    ],
  ],
  "database.setValues": [
    [
      (o, { db, row, points }) =>
        o.database.setValues({ databaseId: db, rowIds: [row], set: { [points]: 2 } }),
      {
        "contents: another value": [
          (o, { db, row, points }) =>
            o.database.setValues({ databaseId: db, rowIds: [row], set: { [points]: 3 } }),
          "refused",
        ],
        "contents: the row beside it": [
          (o, { db, other, points }) =>
            o.database.setValues({ databaseId: db, rowIds: [other], set: { [points]: 3 } }),
          "undone",
        ],
        "contents: another name for the property": [
          (o, { points }) => o.database.updateProperty({ id: points, key: "Size" }),
          "refused",
        ],
        "parent: moves the row out": [
          (o, { row, a }) => o.doc.move({ id: row, parentId: a }),
          "refused",
        ],
      },
    ],
  ],
  "database.delete": [
    [
      (o, { a }) => o.database.create({ workspaceId: W, documentId: a }),
      {
        "contents: a property": [
          (o, { a }) => o.database.addProperty({ databaseId: a, name: "B", type: "text" }),
          "refused",
        ],
      },
    ],
  ],
  "database.restore": [[(o, { db }) => o.database.delete({ id: db }), {}]],
  "database.setOwner": [
    [
      (o, { db }) =>
        o.database.setOwner({ id: db, owner: { plugin: "tasks", key: "tasks", roles: {} } }),
      {
        "contents: another owner": [
          (o, { db }) =>
            o.database.setOwner({ id: db, owner: { plugin: "clips", key: "clips", roles: {} } }),
          "refused",
        ],
      },
    ],
  ],
  "database.update": [
    [
      (o, { db, points }) =>
        o.database.update({
          id: db,
          filter: { type: "condition", propertyId: points, op: "isEmpty" },
        }),
      {
        "contents: another filter": [
          (o, { db, points }) =>
            o.database.update({
              id: db,
              filter: { type: "condition", propertyId: points, op: "isNotEmpty" },
            }),
          "refused",
        ],
        "contents: another setting": [
          (o, { db, kind }) =>
            o.database.update({ id: db, pageLayouts: { by: kind, layouts: [] } } as never),
          "undone",
        ],
      },
    ],
  ],
  "database.setDefinition": [
    [
      redefine,
      {
        "contents: the property it made": [
          (o) => o.database.renameProperty({ id: NEW_PROPERTY, name: "Ben's" }),
          "refused",
        ],
        "contents: a value in the property it made": [
          (o, { db, row }) =>
            o.database.setValues({
              databaseId: db,
              rowIds: [row],
              set: { [NEW_PROPERTY]: "2027-01-05" },
            }),
          "refused",
        ],
        "contents: the view it made": [
          (o, { points }) =>
            o.database.updateView({
              id: NEW_VIEW,
              config: { sorts: [{ propertyId: points, direction: "asc" }] },
            }),
          "refused",
        ],
        "order: of the view it made": [
          (o, { table }) => o.database.moveView({ id: NEW_VIEW, beforeId: table }),
          "refused",
        ],
        "existence: trashes the view it made": [
          (o) => o.database.deleteView({ id: NEW_VIEW }),
          "undone",
        ],
        "existence: another property": [
          (o, { db }) => o.database.addProperty({ databaseId: db, name: "B", type: "text" }),
          "refused",
        ],
        "contents: a property it left alone": [
          (o, { points }) => o.database.renameProperty({ id: points, name: "Ben's" }),
          "refused",
        ],
      },
    ],
  ],
  "database.deleteProperty": [
    [
      (o, { db }) =>
        o.database.addProperty({ databaseId: db, id: NEW_PROPERTY, name: "Mine", type: "text" }),
      {
        "contents: its name": [
          (o) => o.database.renameProperty({ id: NEW_PROPERTY, name: "Ben's" }),
          "refused",
        ],
        "contents: a value in it": [
          (o, { db, row }) =>
            o.database.setValues({ databaseId: db, rowIds: [row], set: { [NEW_PROPERTY]: "B" } }),
          "refused",
        ],
        "contents: a row with a value in it": [
          (o, { db }) =>
            o.database.createRow({ databaseId: db, title: "B", values: { [NEW_PROPERTY]: "B" } }),
          "refused",
        ],
        "contents: another cell of a row": [
          (o, { db, row, points }) =>
            o.database.setValues({ databaseId: db, rowIds: [row], set: { [points]: 9 } }),
          "undone",
        ],
        "existence: trashes it": [(o) => o.database.deleteProperty({ id: NEW_PROPERTY }), "undone"],
      },
    ],
  ],
  "database.restoreProperty": [
    [
      (o, { points }) => o.database.deleteProperty({ id: points }),
      {
        "existence: one with its key": [
          (o, { db }) =>
            o.database.addProperty({ databaseId: db, name: "Points", type: "text", key: "Points" }),
          "refused",
        ],
      },
    ],
  ],
  "database.renameProperty": [
    [
      (o, { points }) => o.database.renameProperty({ id: points, name: "Mine" }),
      {
        "contents: its name": [
          (o, { points }) => o.database.renameProperty({ id: points, name: "Ben's" }),
          "refused",
        ],
        "contents: its key": [
          (o, { points }) => o.database.updateProperty({ id: points, key: "Size" }),
          "undone",
        ],
      },
    ],
  ],
  "database.moveProperty": [
    [
      (o, { points, kind }) => o.database.moveProperty({ id: points, afterId: kind }),
      {
        "order: puts it elsewhere": [
          async (o, { db, points }) => {
            const { properties } = await o.database.get({ id: db });
            await o.database.moveProperty({ id: points, beforeId: properties[0]!.id });
          },
          "refused",
        ],
      },
    ],
  ],
  "database.updateProperty": [
    [
      (o, { kind }) =>
        o.database.updateProperty({ id: kind, config: { options: [{ name: "Mine" }] } }),
      {
        "contents: its options": [
          (o, { kind }) => o.database.addOption({ propertyId: kind, option: { name: "Ben's" } }),
          "refused",
        ],
      },
    ],
    [
      (o, { points }) => o.database.updateProperty({ id: points, key: "Size" }),
      {
        "contents: a value in it": [
          (o, { db, row, points }) =>
            o.database.setValues({ databaseId: db, rowIds: [row], set: { [points]: 3 } }),
          "refused",
        ],
      },
    ],
  ],
  "database.changePropertyType": [
    [
      (o, { points }) => o.database.changePropertyType({ id: points, type: "text" }),
      {
        "contents: a value in it": [
          (o, { db, row, points }) =>
            o.database.setValues({ databaseId: db, rowIds: [row], set: { [points]: "Ben's" } }),
          "refused",
        ],
        "contents: its type": [
          (o, { points }) => o.database.changePropertyType({ id: points, type: "select" }),
          "refused",
        ],
      },
    ],
  ],
  "database.deleteView": [
    [
      (o, { db }) =>
        o.database.createView({ databaseId: db, id: NEW_VIEW, name: "Mine", type: "list" }),
      {
        "contents: its name": [
          (o) => o.database.renameView({ id: NEW_VIEW, name: "Ben's" }),
          "refused",
        ],
        "order: puts it first": [
          (o, { table }) => o.database.moveView({ id: NEW_VIEW, beforeId: table }),
          "refused",
        ],
      },
    ],
  ],
  "database.restoreView": [[(o, { board }) => o.database.deleteView({ id: board }), {}]],
  "database.renameView": [
    [
      (o, { board }) => o.database.renameView({ id: board, name: "Mine" }),
      {
        "contents: its name": [
          (o, { board }) => o.database.renameView({ id: board, name: "Ben's" }),
          "refused",
        ],
      },
    ],
  ],
  "database.moveView": [
    [
      (o, { board, table }) => o.database.moveView({ id: board, beforeId: table }),
      {
        "order: puts it back last": [
          (o, { board, table }) => o.database.moveView({ id: board, afterId: table }),
          "undone",
        ],
        "existence: trashes it": [
          (o, { board }) => o.database.deleteView({ id: board }),
          "refused",
        ],
      },
    ],
  ],
  "database.updateView": [
    [
      (o, { table, points }) =>
        o.database.updateView({
          id: table,
          config: { sorts: [{ propertyId: points, direction: "asc" }] },
        }),
      {
        "contents: another order of rows": [
          (o, { table, points }) =>
            o.database.updateView({
              id: table,
              config: { sorts: [{ propertyId: points, direction: "desc" }] },
            }),
          "refused",
        ],
        "contents: another setting": [
          (o, { table, kind }) =>
            o.database.updateView({
              id: table,
              config: { groupBy: { propertyId: kind } },
            } as never),
          "undone",
        ],
      },
    ],
    [
      (o, { table }) => o.database.updateView({ id: table, type: "board", config: {} }),
      {
        "contents: its type": [
          (o, { table }) => o.database.updateView({ id: table, type: "list", config: {} }),
          "refused",
        ],
      },
    ],
  ],
  "thread.delete": [
    [
      async (o, w) => {
        w.made = (await o.thread.create({ documentId: w.a, kind: "comment", body: "Mine" })).id;
      },
      {
        "contents: a reply": [
          (o, { made }) => o.thread.reply({ threadId: made, body: "Ben's" }),
          "refused",
        ],
        "contents: resolves it": [(o, { made }) => o.thread.resolve({ id: made }), "refused"],
      },
    ],
  ],
  "thread.restore": [[(o, { comment }) => o.thread.delete({ id: comment }), {}]],
  "thread.edit": [
    [
      (o, { comment }) => o.thread.edit({ id: comment, body: "Mine" }),
      {
        // Only its author may: here in another window.
        "contents: edits it": [
          (_, { comment, runtime }) =>
            runtime.execute("thread.edit", { id: comment, body: "Later" }, { history: false }),
          "refused",
        ],
      },
    ],
  ],
  "thread.setAnchor": [
    [
      (o, { comment }) =>
        o.thread.setAnchor({ id: comment, anchor: { quote: "of", prefix: "", suffix: "" } }),
      {
        "contents: puts it elsewhere": [
          (o, { comment }) =>
            o.thread.setAnchor({ id: comment, anchor: { quote: "B", prefix: "", suffix: "" } }),
          "refused",
        ],
      },
    ],
  ],
  "thread.resolve": [
    [
      (o, { comment }) => o.thread.resolve({ id: comment, resolved: true }),
      {
        "contents: opens it again": [
          (o, { comment }) => o.thread.resolve({ id: comment, resolved: false }),
          "undone",
        ],
      },
    ],
  ],
  "attachment.delete": [
    [
      async (o, w) => {
        w.made = (await o.attachment.create(w.file(w.a))).id;
      },
      { "existence: trashes it": [(o, { made }) => o.attachment.delete({ id: made }), "undone"] },
    ],
  ],
  "attachment.restore": [[(o, { picture }) => o.attachment.delete({ id: picture }), {}]],
  "workspace.rename": [
    [
      (o) => o.workspace.rename({ workspaceId: W, name: "Mine" }),
      {
        "contents: its name": [
          (o) => o.workspace.rename({ workspaceId: W, name: "Ben's" }),
          "refused",
        ],
        "contents: its address": [
          (o) => o.workspace.rename({ workspaceId: W, slug: "bens" }),
          "undone",
        ],
      },
    ],
  ],
  // One's own, and nobody else's: a store keeps them for the person who is signed in.
  "favorite.add": [
    [
      async (o, { a }) => {
        await o.favorite.add({ documentId: a });
        await o.favorite.remove({ documentId: a });
      },
      {},
    ],
  ],
  "favorite.remove": [[(o, { a }) => o.favorite.add({ documentId: a }), {}]],
};

type Leaves = Map<string, unknown>;
const STAMPS = /\.(updatedAt|updatedBy|createdAt)$/;
function leaves({ ports: { state } }: World): Leaves {
  const out: Leaves = new Map();
  const walk = (at: string, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value))
      for (const [key, item] of Object.entries(value)) walk(`${at}.${key}`, item);
    else if (!STAMPS.test(at)) out.set(at, JSON.stringify(value ?? null));
  };
  const { docs, bodies, databases, properties, views, threads, attachments, workspaces } = state;
  const all = { docs, bodies, databases, properties, views, threads, attachments, workspaces };
  for (const [table, rows] of Object.entries(all))
    for (const [id, row] of rows as Map<string, unknown>) walk(`${table} ${id}`, row);
  return out;
}

for (const [op, all] of Object.entries(CASES))
  for (const [i, [mine, theirs]] of all.entries()) {
    const name = `${op}${i > 0 ? ` (${i + 1})` : ""}`;
    test(`${name}: undone when nobody has been there`, async () => {
      const w = await world();
      const before = leaves(w);
      await mine(w.ops, w);
      expect(w.ports.state.history.at(-1)!.inverse!.map((step) => step.op)).toContain(op);
      expect(await w.runtime.history.undo()).toBe(true);
      const after = leaves(w);
      for (const [at, value] of before)
        if (after.has(at)) expect([at, after.get(at)]).toEqual([at, value]);
    });
    test.each(Object.entries(theirs))(`${name}: %s`, async (_, [write, outcome]) => {
      const w = await world();
      await mine(w.ops, w);
      const before = leaves(w);
      await write(w.runtime.as(ben, "*", { history: false }), w);
      const between = leaves(w);
      const refused = await w.runtime.history.undo().then(
        () => "undone",
        () => "refused",
      );
      const after = leaves(w);
      const changed = [...new Set([...before.keys(), ...between.keys()])]
        .filter((at) => before.get(at) !== between.get(at))
        .map((at) => [at, between.get(at)] as const);
      expect(changed.length).toBeGreaterThan(0);
      for (const [at, value] of changed) expect([at, after.get(at)]).toEqual([at, value]);
      expect(refused).toBe(outcome);
    });
  }

test("every step an undo can run is here", () => {
  const dir = join(import.meta.dir, "handlers");
  const steps = readdirSync(dir)
    .filter((file) => !file.includes(".test."))
    .flatMap((file) => [
      ...readFileSync(join(dir, file), "utf8").matchAll(/ctx\.inverse\(\s*"([\w.]+)"/g),
    ])
    .map((match) => match[1]!);
  // Only a host that keeps versions by itself restores one by its id (`doc.restoreVersion`).
  const known = new Set([...Object.keys(CASES), "doc.restoreVersion"]);
  expect([...new Set(steps)].filter((op) => !known.has(op))).toEqual([]);
});

test("a property whose place someone else has put back stays, two undos later too", async () => {
  const w = await world();
  await redefine(w.ops, w);
  const id = NEW_PROPERTY;
  const definition = await config(w);
  const [title, ...rest] = definition.properties;
  const set = (ops: World["ops"], properties: typeof definition.properties) =>
    ops.database.setDefinition({ id: w.db, definition: { ...definition, properties } as never });
  await set(w.ops, [title!, ...rest.toReversed()]);
  await set(w.runtime.as(ben, "*", { history: false }), [title!, ...rest]);
  for (let i = 0; i < 2; i++) await w.runtime.history.undo().catch(() => null);
  expect(w.ports.state.properties.get(id)?.deletedAt).toBeNull();
});

test("a property given the type it has is not someone's work", async () => {
  const w = await world();
  const { id } = await w.ops.database.addProperty({ databaseId: w.db, name: "Mine", type: "text" });
  const bens = w.runtime.as(ben, "*", { history: false }).database;
  await bens.changePropertyType({ id, type: "text", config: {} });
  expect(await w.runtime.history.undo()).toBe(true);
  expect(w.ports.state.properties.get(id)?.deletedAt).not.toBeNull();
});

test("what a property held when it was made is not in the way, and what came since is", async () => {
  for (const isFilled of [false, true]) {
    const w = await world();
    // As in a folder of notes: the values are there before the property is.
    await w.runtime
      .as(ada, "*", { history: false })
      .doc.setProperties({ id: w.row, set: { Client: "Acme" } });
    await w.ops.database.addProperty({ databaseId: w.db, name: "Client", type: "text" });
    const bens = w.runtime.as(ben, "*", { history: false });
    if (isFilled) await bens.doc.setProperties({ id: w.other, set: { Client: "Ben's" } });
    const undone = w.runtime.history.undo().then(
      () => true,
      () => false,
    );
    expect(await undone).toBe(!isFilled);
    expect(w.ports.state.docs.get(w.row)?.properties.Client).toBe("Acme");
  }
});

test("my own values in a new property go with it, and so do the numbers it gave out", async () => {
  const w = await world();
  const { id } = await w.ops.database.addProperty({ databaseId: w.db, name: "Mine", type: "text" });
  await w.ops.database.setValues({ databaseId: w.db, rowIds: [w.row], set: { [id]: "Mine" } });
  await w.ops.database.addProperty({ databaseId: w.db, name: "ID", type: "uniqueId" });
  await w.runtime
    .as(ben, "*", { history: false })
    .database.createRow({ databaseId: w.db, title: "Ben's, with a number" });
  for (let i = 0; i < 3; i++) expect(await w.runtime.history.undo()).toBe(true);
  expect(w.ports.state.properties.get(id)?.deletedAt).not.toBeNull();
});

test("a property brought back is not taken away again from under a new value", async () => {
  const w = await world();
  await w.ops.database.deleteProperty({ id: w.points });
  await w.runtime.history.undo();
  await w.runtime.history.redo();
  await w.runtime.history.undo();
  await w.runtime
    .as(ben, "*", { history: false })
    .database.setValues({ databaseId: w.db, rowIds: [w.row], set: { [w.points]: 9 } });
  await expect(w.runtime.history.redo()).rejects.toThrow("a value was changed again since");
  expect(w.ports.state.properties.get(w.points)?.deletedAt).toBeNull();
});

test("an agent's session does not take a property away that a person has filled in", async () => {
  const w = await world();
  const agent = { type: "agent", id: "a", app: "x", onBehalfOf: "ada" } as const;
  const { id } = await w.runtime
    .as(agent, "*", { sessionId: "s" })
    .database.addProperty({ databaseId: w.db, name: "Agent's", type: "text" });
  await w.ops.database.setValues({ databaseId: w.db, rowIds: [w.row], set: { [id]: "Mine" } });
  const { skipped } = await w.ops.history.undoSession({ sessionId: "s" });
  expect(skipped.map(({ operation, reason }) => [operation, reason])).toEqual([
    ["database.addProperty", "conflict"],
  ]);
  expect(w.ports.state.properties.get(id)?.deletedAt).toBeNull();
});
