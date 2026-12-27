// `runImport` (@lydie/plugin-api/import) against a real local backend: pages, links, collections with
// typed properties, relations, files and their names.
import { afterEach, expect, test } from "bun:test";

import type { Backend } from "@lydie/plugin-api";
import {
  importDatabaseEmbed,
  importFileRef,
  importLink,
  newImportId,
  runImport,
} from "@lydie/plugin-api/import";
import type { ImportPlan } from "@lydie/plugin-api/import";
import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import { openNodeStore } from "@lydie/store/node";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { createEventHub, createLocalBackend } from "./local.ts";
import { handledOperations } from "./registry.ts";

const WS = "01973200-0000-0000-0000-000000000000";
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  await removeTempDatabases();
});

async function open(): Promise<Backend> {
  const store = await openNodeStore({ path: tempDatabase() });
  const hub = createEventHub();
  const { blob } = createMemoryPorts();
  const runtime = createRuntime({
    registry: handledOperations(),
    ...store.ports,
    blob,
    events: hub.port,
    actor: { type: "user", id: "u1" },
  });
  const backend = createLocalBackend({
    store,
    runtime,
    blob,
    events: hub,
    info: { workspaceId: WS, persistent: true },
    lingerMs: 0,
  });
  cleanup.push(async () => {
    await backend.close();
    await store.close();
  });
  return backend;
}

function plan() {
  const ids = {
    notes: newImportId(),
    plan: newImportId(),
    untitledA: newImportId(),
    untitledB: newImportId(),
    tasks: newImportId(),
    write: newImportId(),
    ship: newImportId(),
    projects: newImportId(),
    lydie: newImportId(),
    status: newImportId(),
    project: newImportId(),
    estimate: newImportId(),
    due: newImportId(),
    files: newImportId(),
    photo: newImportId(),
    spec: newImportId(),
  };
  const value: ImportPlan = {
    rootTitle: "Notion",
    pages: [
      {
        id: ids.notes,
        parentId: null,
        title: "Notes",
        properties: { icon: "📒", cover: importFileRef(ids.photo) },
        markdown:
          `See [[${importLink(ids.plan)}|the plan]] and [[${importLink(ids.untitledB)}|Untitled]].\n\n` +
          `![[${importFileRef(ids.photo)}]]\n\n![[${importDatabaseEmbed(ids.tasks)}]]\n`,
      },
      { id: ids.plan, parentId: ids.notes, title: "Plan", markdown: "The plan.\n" },
      { id: ids.untitledA, parentId: ids.notes, title: "Untitled", markdown: "" },
      { id: ids.untitledB, parentId: ids.notes, title: "Untitled", markdown: "Second.\n" },
      {
        id: ids.projects,
        parentId: null,
        title: "Projects",
        markdown: "",
        database: { titleName: "Project", properties: [] },
      },
      { id: ids.lydie, parentId: ids.projects, title: "Lydie", markdown: "" },
      {
        id: ids.tasks,
        parentId: ids.notes,
        title: "Tasks",
        markdown: "",
        database: {
          titleName: "Task",
          properties: [
            {
              id: ids.status,
              name: "Status",
              type: "status",
              config: {
                options: [
                  { name: "Not started", color: "gray", group: "todo" },
                  { name: "Done", color: "green", group: "complete" },
                ],
              },
            },
            {
              id: ids.project,
              name: "Project",
              type: "relation",
              config: { relation: { databaseId: ids.projects } },
            },
            {
              id: ids.estimate,
              name: "Estimate",
              type: "number",
              config: { numberFormat: "currency", currency: "USD" },
            },
            { id: ids.due, name: "Due", type: "date", config: { includeTime: true } },
            { id: ids.files, name: "Files", type: "files" },
          ],
        },
      },
      {
        id: ids.write,
        parentId: ids.tasks,
        title: "Write it",
        markdown: "Body of a row.\n",
        values: {
          [ids.status]: "Done",
          [ids.project]: [ids.lydie],
          [ids.estimate]: 120.5,
          [ids.due]: "2026-11-12T15:00",
          [ids.files]: [importFileRef(ids.spec), "https://example.com/a.pdf"],
        },
      },
      {
        id: ids.ship,
        parentId: ids.tasks,
        title: "Ship it",
        markdown: "",
        // Not an option: the database adds it.
        values: { [ids.status]: "Blocked", [ids.estimate]: 3 },
      },
    ],
    files: [
      {
        id: ids.photo,
        name: "photo.png",
        contentType: "image/png",
        pageId: ids.notes,
        size: 3,
        read: async () => new Uint8Array([1, 2, 3]),
      },
      {
        id: ids.spec,
        name: "spec.pdf",
        contentType: "application/pdf",
        pageId: ids.write,
        size: 1,
        read: async () => new Uint8Array([4]),
      },
    ],
    warnings: [{ message: "Something did not carry over.", source: "Notes" }],
  };
  return { ids, plan: value };
}

test("writes pages, links, collections, values and files", async () => {
  const backend = await open();
  // Taken names: the root page and a file get a number.
  await backend.ops.doc.create({ workspaceId: WS, title: "Notion" });
  await backend.attachments.add({
    workspaceId: WS,
    filename: "photo.png",
    contentType: "image/png",
    data: new Uint8Array([9]),
  });
  const { ids, plan: input } = plan();
  const phases = new Set<string>();
  const result = await runImport({ backend, workspace: backend.info }, input, {
    onProgress: (p) => phases.add(p.phase),
  });

  expect(result.rootTitle).toBe("Notion 2");
  expect(result).toMatchObject({
    pages: 9,
    databases: 2,
    files: 2,
    failedFiles: [],
    stopped: false,
  });
  expect(result.warnings).toEqual(input.warnings);
  expect([...phases]).toEqual(["pages", "databases", "bodies", "files", "values"]);

  const [root] = await backend.query("doc.get", { id: result.rootId });
  expect(root?.document).toMatchObject({ title: "Notion 2", parentId: null });
  const top = await backend.query("doc.children", { workspaceId: WS, parentId: result.rootId });
  expect(top.map((d) => d.title)).toEqual(["Notes", "Projects"]);

  const [notes] = await backend.query("doc.get", { id: ids.notes, includeBody: true });
  expect(notes?.document.properties).toEqual({ icon: "📒", cover: "photo 2.png" });
  // A unique path links by path; two "Untitled" pages side by side by id.
  expect(notes?.body?.markdown).toBe(
    `See [[Notion 2/Notes/Plan|the plan]] and [[${ids.untitledB}|Untitled]].\n\n` +
      "![[photo 2.png]]\n\n![[Notion 2/Notes/Tasks.base]]\n",
  );
  const links = await backend.query("doc.links", { id: ids.notes });
  const targets = links.filter((l) => l.kind === "link").map((l) => l.target?.id);
  expect(targets).toEqual([ids.plan, ids.untitledB]);

  const [tasks] = await backend.query("database.get", { id: ids.tasks });
  const byName = new Map(tasks!.properties.map((p) => [p.name, p]));
  expect([...byName.keys()]).toEqual(["Task", "Status", "Project", "Estimate", "Due", "Files"]);
  expect(byName.get("Status")?.config.options?.map((o) => [o.name, o.color])).toEqual([
    ["Not started", "gray"],
    // A value that was not an option becomes one, coloured by the collection, last in To-do.
    ["Blocked", expect.any(String)],
    ["Done", "green"],
  ]);
  expect(byName.get("Project")?.config.relation?.databaseId).toBe(ids.projects);

  const [write] = await backend.query("doc.get", { id: ids.write, includeBody: true });
  const attachments = await backend.query("attachment.list", { workspaceId: WS });
  const spec = attachments.find((a) => a.filename === "spec.pdf");
  expect(spec?.documentId).toBe(ids.write);
  expect(write?.document.properties).toEqual({
    Status: "Done",
    Project: [ids.lydie],
    Estimate: 120.5,
    Due: "2026-11-12T15:00",
    Files: [spec!.id, "https://example.com/a.pdf"],
  });
  expect(write?.body?.markdown).toBe("Body of a row.\n");
  const [ship] = await backend.query("doc.get", { id: ids.ship });
  expect(ship?.document.properties).toEqual({ Status: "Blocked", Estimate: 3 });
});

test("embeds collections a title cannot name by id, and sets a collection's templates", async () => {
  const backend = await open();
  const [page, tasksA, tasksB, odd, weekly] = Array.from({ length: 5 }, newImportId) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const collection = (id: string, title: string, templates?: string[]) => ({
    id,
    parentId: page,
    title,
    markdown: "",
    database: { properties: [], ...(templates ? { templates } : {}) },
  });
  const embeds = [tasksA, tasksB, odd].map((id) => `![[${importDatabaseEmbed(id)}]]`);
  await runImport(
    { backend, workspace: backend.info },
    {
      rootTitle: "Notion",
      pages: [
        { id: page, parentId: null, title: "Home", markdown: `${embeds.join("\n\n")}\n` },
        collection(tasksA, "Tasks", [weekly]),
        collection(tasksB, "Tasks"),
        collection(odd, "To do / doing"),
        { id: weekly, parentId: tasksA, title: "Weekly", markdown: "Every week:\n" },
      ],
      files: [],
      warnings: [],
    },
  );
  const [home] = await backend.query("doc.get", { id: page, includeBody: true });
  expect(home?.body?.markdown).toBe(
    `![[${tasksA}.base]]\n\n![[${tasksB}.base]]\n\n![[${odd}.base]]\n`,
  );
  // What an embed shows is what its link resolved to.
  const links = await backend.query("doc.links", { id: page });
  expect(links.map((l) => l.target?.id)).toEqual([tasksA, tasksB, odd]);
  const [tasks] = await backend.query("database.get", { id: tasksA });
  expect(tasks?.database.config.templateIds).toEqual([weekly]);
});

test("cuts names longer than a collection takes instead of stopping", async () => {
  const backend = await open();
  const [books, review, dune] = Array.from({ length: 3 }, newImportId) as [string, string, string];
  const long = `${"Name ".repeat(60)}end`;
  const result = await runImport(
    { backend, workspace: backend.info },
    {
      rootTitle: "Notion",
      pages: [
        {
          id: books,
          parentId: null,
          title: "Books",
          markdown: "",
          database: {
            titleName: long,
            properties: [{ id: review, name: `Review ${long}`, type: "text" }],
          },
        },
        { id: dune, parentId: books, title: "Dune", markdown: "", values: { [review]: "Good" } },
      ],
      files: [],
      warnings: [],
    },
  );
  expect(result).toMatchObject({ databases: 1, warnings: [], stopped: false });
  const [database] = await backend.query("database.get", { id: books });
  // 200 characters, less the space the first one would end with.
  expect(database!.properties.map((p) => p.name)).toEqual([
    "Name ".repeat(40).trimEnd(),
    `Review ${"Name ".repeat(38)}Nam`,
  ]);
  const [row] = await backend.query("doc.get", { id: dune });
  expect(Object.values(row!.document.properties ?? {})).toEqual(["Good"]);
});

test("stops between steps, keeping what was written", async () => {
  const backend = await open();
  const controller = new AbortController();
  const result = await runImport({ backend, workspace: backend.info }, plan().plan, {
    signal: controller.signal,
    onProgress: (p) => {
      if (p.phase === "databases") controller.abort();
    },
  });
  expect(result.stopped).toBe(true);
  expect(result.files).toBe(0);
  const top = await backend.query("doc.children", { workspaceId: WS, parentId: result.rootId });
  expect(top.map((d) => d.title)).toEqual(["Notes", "Projects"]);
});

test("connects the two sides of a relation, which keep their order and then follow each other", async () => {
  const backend = await open();
  const [tasks, projects, write, ship, site, app, project, back, blocking, blockedBy] = Array.from(
    { length: 10 },
    newImportId,
  ) as [string, string, string, string, string, string, string, string, string, string];
  const side = (id: string, name: string, databaseId: string, reversePropertyId: string) => ({
    id,
    name,
    type: "relation" as const,
    config: { relation: { databaseId, twoWay: true, reversePropertyId } },
  });
  const page = (id: string, parentId: string | null, title: string) => ({
    id,
    parentId,
    title,
    markdown: "",
  });
  const result = await runImport(
    { backend, workspace: backend.info },
    {
      rootTitle: "Notion",
      pages: [
        {
          ...page(tasks, null, "Tasks"),
          database: {
            properties: [
              side(project, "Project", projects, back),
              side(blocking, "Blocking", tasks, blockedBy),
              side(blockedBy, "Blocked by", tasks, blocking),
            ],
          },
        },
        {
          ...page(write, tasks, "Write"),
          values: { [project]: [site], [blocking]: [ship] },
        },
        { ...page(ship, tasks, "Ship"), values: { [project]: [site], [blockedBy]: [write] } },
        {
          ...page(projects, null, "Projects"),
          database: {
            properties: [
              side(back, "Tasks", tasks, project),
              { id: newImportId(), name: "Notes", type: "text" },
            ],
          },
        },
        { ...page(site, projects, "Site"), values: { [back]: [ship, write] } },
        page(app, projects, "App"),
      ],
      files: [],
      warnings: [],
    },
  );
  expect(result.warnings).toEqual([]);

  // No third property, and each where the import has it.
  const names = async (id: string) =>
    (await backend.query("database.get", { id }))[0]!.properties.map((p) => p.name);
  expect(await names(tasks)).toEqual(["Name", "Project", "Blocking", "Blocked by"]);
  expect(await names(projects)).toEqual(["Name", "Tasks", "Notes"]);

  const valuesOf = async (id: string) =>
    (await backend.query("doc.get", { id }))[0]!.document.properties;
  expect(await valuesOf(site)).toEqual({ Tasks: [ship, write] });

  await backend.ops.database.setValues({
    databaseId: tasks,
    updates: [{ rowId: write, set: { [project]: [app], [blocking]: [] } }],
  });
  expect(await valuesOf(site)).toEqual({ Tasks: [ship] });
  expect(await valuesOf(app)).toEqual({ Tasks: [write] });
  expect(await valuesOf(ship)).toEqual({ Project: [site] });

  await backend.ops.database.setValues({
    databaseId: projects,
    updates: [{ rowId: site, set: { [back]: [] } }],
  });
  expect(await valuesOf(ship)).toEqual({});
});
