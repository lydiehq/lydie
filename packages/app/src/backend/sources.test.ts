// The connectors' sync engine (@lydie/plugin-api/sources) against a real local backend: a feed's
// first sync creates pages and properties, a second only refreshes the source's values, a page's
// own properties and text are never touched, a sync is one undo step, and lookups fill pages in.
import { afterEach, expect, test } from "bun:test";

import type { Backend } from "@lydie/plugin-api";
import { defineSource, fillRows, readRows, syncFeed } from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";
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

const films = defineSource({
  id: "test-films",
  name: "Test films",
  description: "",
  kind: "feed",
  settings: [],
  fields: [
    { key: "Year", name: "Year", type: "number" },
    { key: "Genres", name: "Genres", type: "multiSelect" },
    { key: "Poster", name: "Poster", type: "files" },
  ],
  defaults: { Status: "Watched" },
  pull: async () => [],
});

const item = (slug: string, title: string, year: number, genres: string[]): SourceItem => ({
  link: `https://films.example.com/${slug}/`,
  title,
  values: { Year: year, Genres: genres, Poster: [`https://img.example.com/${slug}.jpg`] },
  markdown: `![${title}](https://img.example.com/${slug}.jpg)`,
});

test("syncs a feed into a collection without touching what is the person's", async () => {
  const backend = await open();
  const { database } = await backend.ops.database.create({ workspaceId: WS, title: "Films" });
  await backend.ops.database.addProperty({
    databaseId: database.id,
    name: "Status",
    type: "select",
  });
  await backend.ops.database.addProperty({ databaseId: database.id, name: "Notes", type: "text" });

  const first = await syncFeed(backend, database.id, films, [
    item("heat", "Heat", 1995, ["Crime"]),
    item("alien", "Alien", 1979, ["Horror", "Science fiction"]),
  ]);
  expect(first).toMatchObject({ created: 2, updated: 0 });
  const [definition] = await backend.query("database.get", { id: database.id });
  expect(definition!.properties.map((p) => p.name)).toEqual([
    "Name",
    "Status",
    "Notes",
    "Link",
    "Year",
    "Genres",
    "Poster",
  ]);
  let rows = await readRows(backend, database.id);
  const heat = rows.find((r) => r.title === "Heat")!;
  expect(heat.properties).toMatchObject({
    Link: "https://films.example.com/heat/",
    Year: 1995,
    Genres: ["Crime"],
    Status: "Watched",
  });
  const [doc] = await backend.query("doc.get", { id: heat.id, includeBody: true });
  expect(doc!.body?.markdown).toContain("![Heat](https://img.example.com/heat.jpg)");

  // The person renames the page, writes notes and their own text, and changes the status.
  await backend.ops.doc.rename({ id: heat.id, title: "Heat (director's cut)" });
  await backend.ops.database.writeRows({
    databaseId: database.id,
    rows: [
      { id: heat.id, values: { Notes: "Diner scene!", Status: "Rewatch" }, markdown: "Mine." },
    ],
  });

  // The source corrects the year; Alien is unchanged.
  const second = await syncFeed(backend, database.id, films, [
    item("heat", "Heat", 1996, ["Crime"]),
    item("alien", "Alien", 1979, ["Horror", "Science fiction"]),
  ]);
  expect(second).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
  rows = await readRows(backend, database.id);
  expect(rows).toHaveLength(2);
  const after = rows.find((r) => r.id === heat.id)!;
  expect(after.title).toBe("Heat (director's cut)");
  expect(after.properties).toMatchObject({ Year: 1996, Notes: "Diner scene!", Status: "Rewatch" });
  const [kept] = await backend.query("doc.get", { id: heat.id, includeBody: true });
  expect(kept!.body?.markdown.trim()).toBe("Mine.");

  // A sync is one undo step.
  expect(await backend.history.undo()).toBe(true);
  rows = await readRows(backend, database.id);
  expect(rows.find((r) => r.id === heat.id)!.properties.Year).toBe(1995);
});

test("an entry with a very long title comes in with it cut, and does not stop the others", async () => {
  const backend = await open();
  const { database } = await backend.ops.database.create({ workspaceId: WS, title: "Posts" });
  // As a feed of a service without titles has them: the whole post.
  const post = `a${"😀".repeat(200)}`;
  const items = [item("post", post, 2026, []), item("heat", "Heat", 1995, [])];
  expect(await syncFeed(backend, database.id, films, items)).toMatchObject({ created: 2 });
  const titles = (await readRows(backend, database.id)).map((row) => row.title);
  expect(titles.toSorted()).toEqual(["Heat", `a${"😀".repeat(127)}`]);
});

test("a sync that runs by itself is not an undo step", async () => {
  const backend = await open();
  const { database } = await backend.ops.database.create({ workspaceId: WS, title: "Films" });
  await backend.ops.doc.rename({ id: database.id, title: "My films" });
  await syncFeed(backend, database.id, films, [item("heat", "Heat", 1995, [])], { history: false });
  expect(await readRows(backend, database.id)).toHaveLength(1);
  // Undo goes past it, to the rename.
  expect(backend.history.state("default").undoLabel).not.toContain("Sync");
});

test("fills in pages from lookup matches: values and Link, never the title", async () => {
  const backend = await open();
  const { database } = await backend.ops.database.create({ workspaceId: WS, title: "Books" });
  const row = await backend.ops.database.createRow({ databaseId: database.id, title: "dune" });
  const result = await fillRows(
    backend,
    database.id,
    films,
    new Map([[row.id, item("dune", "Dune", 1965, ["Science fiction"])]]),
  );
  expect(result).toMatchObject({ updated: 1 });
  const [filled] = await readRows(backend, database.id);
  expect(filled).toMatchObject({
    title: "dune",
    properties: { Link: "https://films.example.com/dune/", Year: 1965 },
  });
});

test("a sync finds the pages the collection's first view leaves out", async () => {
  const backend = await open();
  const { database, views } = await backend.ops.database.create({
    workspaceId: WS,
    title: "Films",
  });
  const items = [item("heat", "Heat", 1995, []), item("alien", "Alien", 1979, [])];
  await syncFeed(backend, database.id, films, items);
  await backend.ops.database.updateView({ id: views[0]!.id, config: { limit: 1 } });
  expect(await syncFeed(backend, database.id, films, items)).toMatchObject({
    created: 0,
    unchanged: 2,
  });
});
