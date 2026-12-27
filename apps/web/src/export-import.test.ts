// A workspace exported as Markdown and imported into another one comes back with its collections:
// the export's own zip, read by the Markdown importer and written by `runImport`.
import { afterEach, expect, test } from "bun:test";

import { createEventHub, createLocalBackend, handledOperations } from "@lydie/app/backend";
import { parse } from "@lydie/markdown";
import type { AppApi, Backend, ImporterDef, PluginContext } from "@lydie/plugin-api";
import { runImport } from "@lydie/plugin-api/import";
import importMarkdownPlugin from "@lydie/plugin-import-markdown";
import { createRuntime, exportWorkspace, zipStream } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import { openNodeStore } from "@lydie/store/node";

const root = (process.env.TMPDIR ?? process.env.TEMP ?? "/tmp").replace(/[\\/]$/, "");
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function open(workspaceId: string) {
  const path = `${root}/lydie-web-${crypto.randomUUID()}.sqlite`;
  const store = await openNodeStore({ path });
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
    info: { workspaceId, persistent: true },
    lingerMs: 0,
  });
  cleanup.push(async () => {
    await backend.close();
    await store.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = Bun.file(path + suffix);
      if (await file.exists()) await file.delete();
    }
  });
  return { backend, store, blob };
}

function markdownImporter(): ImporterDef {
  let importer: ImporterDef | undefined;
  importMarkdownPlugin.activate({
    importers: { register: (def: ImporterDef) => void (importer = def) },
  } as unknown as PluginContext);
  return importer!;
}

const editor = {
  splitFrontmatter(markdown: string) {
    const result = parse(markdown);
    const start = result.frontmatter?.to ?? 0;
    return { properties: result.properties, body: start ? markdown.slice(start) : markdown };
  },
  fromMarkdown: (markdown: string) => ({ content: parse(markdown).doc.toJSON(), source: markdown }),
  toMarkdown: (original: { source: string }) => original.source,
};

// A collection as someone reads it: names instead of ids.
async function described(backend: Backend, workspaceId: string, title: string) {
  const { entries } = await backend.ops.doc.listTree({ workspaceId });
  const titles = new Map(entries.map((e) => [e.id, e.title]));
  const id = entries.find((e) => e.title === title)!.id;
  const [definition] = await backend.query("database.get", { id });
  const { properties, views, database } = definition!;
  const names = new Map(properties.map((p) => [p.id, p.name]));
  const name = (propertyId: string) => names.get(propertyId) ?? propertyId;
  const rows = await backend.query("doc.children", { workspaceId, parentId: id });
  return {
    properties: properties.map((p) => ({
      name: p.name,
      type: p.type,
      key: p.key,
      options: p.config.options?.map((o) => [o.name, o.color]),
      relation: p.config.relation && {
        to: titles.get(p.config.relation.databaseId),
        twoWay: p.config.relation.twoWay,
      },
      numberFormat: p.config.numberFormat,
    })),
    views: views.map((v) => ({
      name: v.name,
      type: v.type,
      filter: JSON.stringify(v.config.filter).replace(/[0-9a-f-]{36}/g, name),
      sorts: v.config.sorts.map((s) => [name(s.propertyId), s.direction]),
      groupBy: v.config.groupBy && name(v.config.groupBy.propertyId),
      hidden: v.config.columns.filter((c) => !c.visible).map((c) => name(c.propertyId)),
      summaries: Object.entries(v.config.summaries).map(([k, fn]) => [name(k), fn]),
    })),
    templates: database.config.templateIds.map((t) => titles.get(t)),
    rows: rows.map((row) => ({
      title: row.title,
      values: Object.fromEntries(
        Object.entries(row.properties).map(([key, value]) => [
          key,
          Array.isArray(value) ? value.map((v) => titles.get(v) ?? v) : value,
        ]),
      ),
    })),
  };
}

test("an export's collections come back with their properties, views and values", async () => {
  const A = "01973200-0000-0000-0000-00000000000a";
  const B = "01973200-0000-0000-0000-00000000000b";
  const from = await open(A);
  const ops = from.backend.ops;

  const projects = await ops.database.create({ workspaceId: A, title: "Projects" });
  const tasks = await ops.database.create({ workspaceId: A, title: "Tasks" });
  await ops.database.create({ workspaceId: A, title: "Empty" });
  const status = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Status",
    type: "status",
    config: {
      options: [
        { name: "Todo", color: "gray", group: "todo" },
        { name: "Done", color: "green", group: "complete" },
      ],
    },
  });
  const estimate = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Estimate",
    type: "number",
    config: { numberFormat: "currency", currency: "USD" },
  });
  const project = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Project",
    type: "relation",
    config: { relation: { databaseId: projects.database.id, twoWay: true } },
  });
  await ops.database.createView({
    databaseId: tasks.database.id,
    name: "Board",
    type: "board",
    config: {
      filter: {
        type: "condition",
        propertyId: estimate.id,
        op: "gt",
        value: 1,
      },
      sorts: [{ propertyId: estimate.id, direction: "desc" }],
      groupBy: { propertyId: status.id, direction: "asc" },
      columns: [{ propertyId: project.id, visible: false }],
      summaries: { [estimate.id]: "Sum" },
      limit: null,
      subGroupBy: null,
      layout: {},
      extra: {},
    },
  });
  const site = await ops.database.createRow({ databaseId: projects.database.id, title: "Site" });
  const write = await ops.database.createRow({
    databaseId: tasks.database.id,
    title: "Write",
    values: { [status.id]: "Done", [estimate.id]: 120.5, [project.id]: [site.id] },
  });
  await ops.doc.updateBody({ id: write.id, markdown: "Body of a row.\n" });
  // After "Write": not where its name would put it.
  await ops.database.createRow({
    databaseId: tasks.database.id,
    title: "Ship",
    values: { [status.id]: "Todo", [project.id]: [site.id] },
  });
  const weekly = await ops.database.createRow({ databaseId: tasks.database.id, title: "Weekly" });
  await ops.database.update({ id: tasks.database.id, templateIds: [weekly.id] });
  await ops.doc.create({ workspaceId: A, title: "Home", markdown: "![[Tasks.base#Board]]\n" });

  const zip = await new Response(
    zipStream(exportWorkspace({ read: (fn) => from.store.ports.db.read(fn), blob: from.blob }, A)),
  ).blob();
  const plan = await markdownImporter().read([new File([zip], "My notes.zip")], {
    app: { editor } as unknown as AppApi,
    onProgress: () => {},
    signal: new AbortController().signal,
  });
  expect(plan.warnings).toEqual([]);

  // The same database would do, but another one shows that no id of the export is needed.
  const to = await open(B);
  const result = await runImport({ backend: to.backend, workspace: to.backend.info }, plan);
  expect(result.warnings).toEqual([]);
  expect(result).toMatchObject({ rootTitle: "My notes", databases: 3 });

  for (const title of ["Tasks", "Projects", "Empty"]) {
    expect(await described(to.backend, B, title)).toEqual(await described(from.backend, A, title));
  }
  const tasksIn = await described(to.backend, B, "Tasks");
  expect(tasksIn.views.map((v) => v.name)).toEqual(["Table", "Board"]);
  expect(tasksIn.templates).toEqual(["Weekly"]);
  expect(tasksIn.rows.find((r) => r.title === "Write")?.values).toEqual({
    Status: "Done",
    Estimate: 120.5,
    Project: ["Site"],
  });

  // Importing it again, beside the first, takes nothing from it.
  const again = await runImport(
    { backend: to.backend, workspace: to.backend.info },
    await markdownImporter().read([new File([zip], "My notes.zip")], {
      app: { editor } as unknown as AppApi,
      onProgress: () => {},
      signal: new AbortController().signal,
    }),
  );
  expect(again.warnings).toEqual([]);
  expect(again.rootTitle).toBe("My notes 2");
});
