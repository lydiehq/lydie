import { describe, expect, it } from "bun:test";

import type { TemplateBundle } from "@lydie/contract";
import { templateBundle } from "@lydie/contract/templates";

import { freshIds, linkTargets, remap, rewriteLinks, uniqueTitle } from "./handlers/template.ts";
import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const WS = "01JWORKSPACE0000000000000A";

function setup() {
  const ports = createMemoryPorts();
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u" } });
  return { ports, runtime, ops: runtime.ops };
}

const bundle = templateBundle("reading-list")!;
const templateIds = new Set<string>();
JSON.stringify(bundle, (_, v: unknown) => {
  if (typeof v === "string" && /^[0-9a-f-]{36}$/.test(v)) templateIds.add(v);
  return v;
});

describe("template.install (LYD-502)", () => {
  it("adds the reading list with new ids, its embed and links pointing at the copy", async () => {
    const { ops } = setup();
    const { document, documents } = await ops.template.install({
      workspaceId: WS,
      template: "reading-list",
    });
    expect(document.title).toBe("Reading list");
    expect(document.properties).toEqual({ icon: "📚" });
    expect(documents).toBe(bundle.pages.length);

    const { entries } = await ops.doc.listTree({ workspaceId: WS });
    expect(entries.map((e) => [e.depth, e.title])).toEqual(
      bundle.pages.map((p) => [
        p.id === bundle.rootId ? 0 : p.parentId === bundle.rootId ? 1 : 2,
        p.title,
      ]),
    );
    for (const e of entries) expect(templateIds.has(e.id)).toBe(false);

    const books = entries.find((e) => e.title === "Books")!;
    const def = await ops.database.get({ id: books.id });
    expect(def.properties.map((p) => p.name)).toEqual(
      bundle.databases[0]!.definition.properties.map((p) => p.name),
    );
    expect(def.views.map((v) => v.name)).toEqual(["Shelf", "All books", "Read"]);
    expect(def.database.config.source).toEqual({ connector: "open-library", settings: {} });
    const own = new Set(def.properties.map((p) => p.id));
    for (const p of def.properties) expect(templateIds.has(p.id)).toBe(false);
    for (const v of def.views) {
      expect(templateIds.has(v.id)).toBe(false);
      for (const c of v.config.columns) expect(own.has(c.propertyId)).toBe(true);
      if (v.config.groupBy) expect(own.has(v.config.groupBy.propertyId)).toBe(true);
    }
    // The views work on the copy: the Read view filters on the new Status property.
    const read = def.views.find((v) => v.name === "Read")!;
    const result = await ops.database.query({ databaseId: books.id, viewId: read.id });
    expect(result.rows.map((r) => r.title)).toEqual([
      "Braiding Sweetgrass",
      "The Overstory",
      "The Left Hand of Darkness",
    ]);

    const { body } = await ops.doc.get({ id: document.id });
    expect(body?.markdown).toContain("![[Reading list/Books.base]]");
    expect(body?.markdown).toContain("[[Reading list/Books|Books]]");
    const { links } = await ops.doc.outgoingLinks({ id: document.id });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.target?.id).toBe(books.id);
  });

  it("numbers a second copy and keeps each copy's links to itself", async () => {
    const { ops } = setup();
    // A page elsewhere with the collection's title must not take the links.
    await ops.doc.create({ workspaceId: WS, title: "Books" });
    const first = await ops.template.install({ workspaceId: WS, template: "reading-list" });
    const second = await ops.template.install({ workspaceId: WS, template: "reading-list" });
    expect(second.document.title).toBe("Reading list 2");
    for (const copy of [first, second]) {
      const { entries } = await ops.doc.listChildren({
        workspaceId: WS,
        parentId: copy.document.id,
      });
      const books = entries.find((e) => e.title === "Books")!;
      const { links } = await ops.doc.outgoingLinks({ id: copy.document.id });
      for (const link of links) expect(link.target?.id).toBe(books.id);
    }
  });

  it("goes under a parent, and is one undo step", async () => {
    const { ops, runtime } = setup();
    const parent = await ops.doc.create({ workspaceId: WS, title: "Home" });
    runtime.history.clear();
    const { document } = await ops.template.install({
      workspaceId: WS,
      template: "reading-list",
      parentId: parent.id,
    });
    expect(document.parentId).toBe(parent.id);
    expect(runtime.history.state()).toMatchObject({ undoLabel: "Install a template" });
    expect(await runtime.history.undo()).toBe(true);
    expect(runtime.history.canUndo()).toBe(false);
    const { entries } = await ops.doc.listTree({ workspaceId: WS });
    expect(entries.map((e) => e.title)).toEqual(["Home"]);
  });

  it("refuses a parent in the trash", async () => {
    const { ops } = setup();
    const parent = await ops.doc.create({ workspaceId: WS, title: "Gone" });
    await ops.doc.delete({ id: parent.id });
    await expect(
      ops.template.install({ workspaceId: WS, template: "reading-list", parentId: parent.id }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("template.install: recipes", () => {
  const recipes = templateBundle("recipes")!;
  const recipeIds = new Set<string>();
  JSON.stringify(recipes, (_, v: unknown) => {
    if (typeof v === "string" && /^[0-9a-f-]{36}$/.test(v)) recipeIds.add(v);
    return v;
  });

  it("adds the recipe book with working views, its formula and links on the copy", async () => {
    const { ops, runtime } = setup();
    runtime.history.clear();
    const { document, documents } = await ops.template.install({
      workspaceId: WS,
      template: "recipes",
    });
    expect(document.title).toBe("Recipe book");
    expect(documents).toBe(recipes.pages.length);
    const { entries } = await ops.doc.listTree({ workspaceId: WS });
    for (const e of entries) expect(recipeIds.has(e.id)).toBe(false);

    const collection = entries.find((e) => e.title === "Recipes")!;
    const def = await ops.database.get({ id: collection.id });
    expect(def.views.map((v) => [v.name, v.type])).toEqual([
      ["By course", "board"],
      ["All recipes", "table"],
      ["Quick", "table"],
    ]);
    for (const p of def.properties) expect(recipeIds.has(p.id)).toBe(false);
    const time = def.properties.find((p) => p.name === "Time")!;

    const quick = def.views.find((v) => v.name === "Quick")!;
    const fast = await ops.database.query({ databaseId: collection.id, viewId: quick.id });
    expect(fast.rows.map((r) => [r.title, r.computed[time.id]])).toEqual([
      ["Guacamole", "10 min"],
      ["Fluffy pancakes", "25 min"],
      ["Shakshuka", "30 min"],
    ]);
    const board = def.views.find((v) => v.name === "By course")!;
    const all = await ops.database.query({ databaseId: collection.id, viewId: board.id });
    const chicken = all.rows.find((r) => r.title.startsWith("Roast chicken"))!;
    expect(chicken.computed[time.id]).toBe("1 h 45 min");
    expect(chicken.properties).toMatchObject({ Course: "Main", Status: "Favourite", Serves: 4 });

    const { body } = await ops.doc.get({ id: document.id });
    expect(body?.markdown).toContain("![[Recipe book/Recipes.base]]");
    const { links } = await ops.doc.outgoingLinks({ id: document.id });
    expect(links.length).toBe(2);
    for (const link of links) expect(link.target?.id).toBe(collection.id);

    // Ingredients are a checklist, the method numbered steps.
    const frikadeller = entries.find((e) => e.title === "Frikadeller")!;
    const page = await ops.doc.get({ id: frikadeller.id });
    expect(page.document.properties).toMatchObject({ icon: "🧆" });
    expect(page.body?.markdown).toContain("- [ ] 500 g minced pork");
    expect(page.body?.markdown).toContain("1. Stir the mince");

    expect(await runtime.history.undo()).toBe(true);
    expect((await ops.doc.listTree({ workspaceId: WS })).entries).toEqual([]);
  });
});

describe("template helpers", () => {
  const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
  // Two collections related to each other, and a page linking to a row.
  const related: TemplateBundle = {
    slug: "t",
    title: "Top",
    description: "",
    icon: null,
    pageCount: 5,
    rootId: id(1),
    pages: [
      { id: id(1), parentId: null, title: "Top", properties: {}, markdown: "See [[Plan]]." },
      { id: id(2), parentId: id(1), title: "Projects", properties: {}, markdown: "" },
      { id: id(3), parentId: id(2), title: "Plan", properties: { Tasks: [id(5)] }, markdown: "" },
      { id: id(4), parentId: id(1), title: "Tasks", properties: {}, markdown: "" },
      {
        id: id(5),
        parentId: id(4),
        title: "Write",
        properties: { Project: [id(3)] },
        markdown: "",
      },
    ],
    databases: [
      {
        id: id(2),
        definition: {
          config: {} as never,
          properties: [
            { id: id(10), name: "Name", type: "title", key: "title", config: {} },
            {
              id: id(11),
              name: "Tasks",
              type: "relation",
              key: "Tasks",
              config: { relation: { databaseId: id(4) } } as never,
            },
          ],
          views: [],
        },
      },
    ],
  };

  it("gives every id a new one and rewrites relations both ways", () => {
    let n = 100;
    const ids = freshIds(related, () => id(n++));
    expect([...ids.keys()].sort()).toEqual([1, 2, 3, 4, 5, 10, 11].map(id).sort());
    expect(remap(related.pages[2]!.properties, ids)).toEqual({ Tasks: [ids.get(id(5))!] });
    expect(remap(related.pages[4]!.properties, ids)).toEqual({ Project: [ids.get(id(3))!] });
    const def = remap(related.databases[0]!.definition, ids);
    expect(def.properties[1]).toMatchObject({
      id: ids.get(id(11)),
      config: { relation: { databaseId: ids.get(id(4)) } },
    });
  });

  it("points links at the copy's path, keeping what they showed", () => {
    const ids = freshIds(related, crypto.randomUUID.bind(crypto));
    const targets = linkTargets(related.pages, related.rootId, "Top 2", ids);
    expect(rewriteLinks("See [[Plan]], [[Projects/Plan#Why|why]].", targets)).toBe(
      "See [[Top 2/Projects/Plan|Plan]], [[Top 2/Projects/Plan#Why|why]].",
    );
    expect(rewriteLinks("![[Tasks.base#Board]] and ![[Top]]", targets)).toBe(
      "![[Top 2/Tasks.base#Board]] and ![[Top 2]]",
    );
    expect(rewriteLinks(`[[${id(5)}]]`, targets)).toBe("[[Top 2/Tasks/Write|Write]]");
    // Not a page of the template: left as written.
    expect(rewriteLinks("[[Elsewhere]] `[x](y)`", targets)).toBe("[[Elsewhere]] `[x](y)`");
  });

  it("numbers a title that a sibling has", () => {
    expect(uniqueTitle("Reading list", ["Home"])).toBe("Reading list");
    expect(uniqueTitle("Reading list", ["reading list", "Reading list 2"])).toBe("Reading list 3");
  });
});
