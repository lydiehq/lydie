// The workspaces recordings start from, made with the operations themselves on a memory store and
// written to seeds/ as rows.
import { PropertyConfig } from "@lydie/contract";
import type { DatabaseDefinition, DatabaseProperty } from "@lydie/contract";

import { createRuntime } from "../src/runtime.ts";
import { createSnapshotVersions } from "../src/versions.ts";
import { memoryHost } from "./host.ts";
import { canonical, mintedId, USER } from "./recording.ts";

export const WS = "ws1";
// A second workspace, which has no slug as a folder's has none.
export const OTHER_WS = "ws2";
export const AGENT = { type: "agent", id: "a1", app: "claude", onBehalfOf: "u1" } as const;
export const OTHER_USER = { type: "user", id: "u2" } as const;

const at = "2027-01-01T08:00:00.000Z";
const optionIn = (p: DatabaseProperty, name: string) =>
  p.config.options!.find((option) => option.name === name)!.id;

export async function workspaceSeed() {
  const host = memoryHost("local");
  await host.addWorkspace({
    id: WS,
    name: "Studio",
    slug: "studio",
    createdAt: at,
    updatedAt: at,
  });
  await host.addWorkspace({ id: OTHER_WS, name: "Folder", createdAt: at, updatedAt: at });
  let tick = Date.parse(at);
  let minted = 0;
  const ids = { uuid: () => mintedId(++minted, "8000") };
  const runtime = createRuntime({
    ...host,
    actor: USER,
    ids,
    versions: createSnapshotVersions(host.versions, { ids }),
    clock: { now: () => new Date((tick += 60_000)) },
  });
  const { ops } = runtime;
  const doc = (title: string, more: object = {}) =>
    ops.doc.create({ workspaceId: WS, title, ...more });

  const projects = await doc("Projects");
  const atlas = await doc("Atlas", {
    parentId: projects.id,
    properties: { status: "active", tags: ["map", "2027"], aliases: ["The map"] },
    markdown: "# Atlas\n\nGoals for the year. ^goals\n\nSee [[Roadmap]] and [[Missing]].\n",
  });
  const roadmap = await doc("Roadmap", { parentId: projects.id, properties: { tags: ["map"] } });
  const notes = await doc("Notes", { parentId: atlas.id, markdown: "Under [[Atlas]].\n" });
  const journal = await doc("Journal", {
    properties: { tags: "map", about: "[[Atlas]]" },
    markdown: "The atlas is on track: [[Atlas#^goals]], [road](./Projects/Roadmap.md).\n",
  });
  // Two made at the same moment on two devices: siblings with one sort key.
  const twinA = await doc("Twin", { sortKey: "b00" });
  const twinB = await doc("Twin", { sortKey: "b00" });
  const old = await doc("Old plans", { markdown: "[[Atlas]]\n" });
  const oldChild = await doc("Old child", { parentId: old.id });
  const goneEarlier = await doc("Gone earlier", { parentId: old.id });
  await ops.doc.delete({ id: goneEarlier.id });
  await ops.doc.delete({ id: old.id });
  const elsewhere = await ops.doc.create({ workspaceId: OTHER_WS, title: "Elsewhere" });
  await runtime.as(AGENT).doc.updateBody({
    id: notes.id,
    markdown: "Under [[Atlas]], rewritten.\n",
  });

  const clients = await ops.database.create({ workspaceId: WS, title: "Clients" });
  const clientsDb = clients.database.id;
  const active = await ops.database.addProperty({
    databaseId: clientsDb,
    name: "Active",
    type: "checkbox",
  });
  const tasks = await ops.database.create({ workspaceId: WS, title: "Tasks", viewType: "board" });
  const db = tasks.database.id;
  const property = (name: string, type: DatabaseProperty["type"], more: object = {}) =>
    ops.database.addProperty({ databaseId: db, name, type, ...more });
  const number = await property("ID", "uniqueId", { config: { prefix: "TSK" } });
  const status = await property("Status", "status");
  const labels = await property("Labels", "multiSelect", {
    config: {
      options: [
        { name: "red", color: "red" },
        { name: "blue", color: "blue" },
      ],
    },
  });
  const estimate = await property("Estimate", "number", { config: { numberFormat: "integer" } });
  const due = await property("Due", "date");
  const client = await property("Client", "relation", {
    config: { relation: { databaseId: clientsDb, twoWay: true } },
    reverseName: "Tasks",
  });
  const double = await property("Double", "formula", { config: { expression: "Estimate * 2" } });
  const rollup = await property("Client active", "rollup", {
    config: {
      rollup: {
        relationPropertyId: client.id,
        targetPropertyId: active.id,
        function: "checked",
      },
    },
  });
  const removed = await property("Priority", "select", { config: { options: [{ name: "high" }] } });
  const finish = await property("Finish", "button", {
    config: {
      button: {
        actions: [
          { type: "setValues", values: { Status: "Done", Due: { today: true } } },
          { type: "addPage", databaseId: clientsDb, title: "From {Name}", linkBack: "Tasks" },
        ],
      },
    },
  });
  const acme = await ops.database.createRow({
    databaseId: clientsDb,
    title: "Acme",
    values: { [active.id]: true },
  });
  const bolt = await ops.database.createRow({ databaseId: clientsDb, title: "Bolt" });
  const row = (title: string, values: Record<string, unknown> = {}) =>
    ops.database.createRow({ databaseId: db, title, values: values as never });
  const write = await row("Write", {
    [status.id]: "In progress",
    [labels.id]: ["red"],
    [estimate.id]: 3,
    [client.id]: [acme.id],
    [removed.id]: "high",
  });
  const review = await row("Review", {
    [status.id]: "Done",
    [labels.id]: ["red", "blue"],
    [due.id]: "2027-02-01",
  });
  const plain = await row("Plain");
  const goneRow = await row("Gone row", { [estimate.id]: 8 });
  const template = await row("Template", { [status.id]: "Not started", [labels.id]: ["blue"] });
  await ops.doc.updateBody({ id: template.id, markdown: "## Checklist\n\n- [ ] first\n" });
  await ops.doc.updateBody({ id: write.id, markdown: "Ask [[Acme]].\n" });
  await ops.database.update({ id: db, templateIds: [template.id] });
  await ops.database.deleteRows({ databaseId: db, rowIds: [goneRow.id] });
  await ops.database.deleteProperty({ id: removed.id });
  const board = tasks.views[0]!;
  const table = await ops.database.createView({
    databaseId: db,
    name: "All",
    type: "table",
    config: {
      filter: { type: "condition", propertyId: "Estimate", op: "gt", value: 1 },
      sorts: [{ propertyId: "Due", direction: "desc" }],
    },
  });
  const goneView = await ops.database.createView({
    databaseId: db,
    name: "Dated",
    type: "calendar",
  });
  await ops.database.deleteView({ id: goneView.id });
  const sheet = await ops.database.create({ workspaceId: WS, title: "Sheet", rows: "records" });
  const wasDb = await ops.database.create({ workspaceId: WS, title: "Was a database" });
  await ops.database.delete({ id: wasDb.database.id });

  const file = (filename: string, digit: string, documentId: string | null = null) =>
    ops.attachment.create({
      workspaceId: WS,
      documentId,
      filename,
      contentType: "image/png",
      size: 12,
      sha256: digit.repeat(64),
    });
  const picture = await file("map.png", "a", atlas.id);
  const loose = await file("logo.png", "a");
  const goneFile = await file("old.png", "b");
  await ops.attachment.delete({ id: goneFile.id });

  const note = await ops.thread.create({
    documentId: atlas.id,
    body: "Agreed in December",
    quote: "Goals for the year.",
  });
  const answered = await ops.thread.reply({ threadId: note.id, body: "By whom?" });
  const reply = answered.replies[0]!;
  const others = await runtime.as(OTHER_USER).thread.create({
    documentId: atlas.id,
    kind: "comment",
    body: "Too vague",
  });
  const goneThread = await ops.thread.create({ documentId: journal.id, body: "Never mind" });
  await ops.thread.delete({ id: goneThread.id });
  await ops.favorite.add({ documentId: atlas.id });
  await ops.favorite.add({ documentId: journal.id });

  const state = canonical(await host.dump());
  // A store may write a configuration's keys in its schema's order, and files show it.
  for (const row of state.properties) row.config = PropertyConfig.parse(row.config);
  state.history = [];
  state.activity = [];
  const id = <T extends Record<string, { id: string }>>(rows: T) =>
    Object.fromEntries(Object.entries(rows).map(([name, value]) => [name, value.id])) as {
      [K in keyof T]: string;
    };
  const definition: DatabaseDefinition = await ops.database.get({ id: db });
  return {
    seed: { name: "workspace", state },
    definition,
    ids: {
      ...id({ projects, atlas, roadmap, notes, journal, twinA, twinB, old, oldChild }),
      ...id({ goneEarlier, elsewhere, acme, bolt, write, review, plain, goneRow, template }),
      ...id({ number, status, labels, estimate, due, client, double, rollup, removed, finish }),
      ...id({ board, table, goneView, picture, loose, goneFile, note, reply, others, goneThread }),
      active: active.id,
      title: tasks.properties[0]!.id,
      reverse: client.config.relation!.reversePropertyId!,
      clientsView: clients.views[0]!.id,
      clientsDb,
      db,
      sheet: sheet.database.id,
      wasDb: wasDb.database.id,
      red: optionIn(labels, "red"),
      blue: optionIn(labels, "blue"),
    },
  };
}

export type WorkspaceSeed = Awaited<ReturnType<typeof workspaceSeed>>;
export type SeedIds = WorkspaceSeed["ids"];
