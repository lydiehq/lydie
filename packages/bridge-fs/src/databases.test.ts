// Databases on disk: `<Folder>/<Folder>.base` and row frontmatter, both ways.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DatabaseDefinition } from "@lydie/contract";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  cleanup,
  fixtureVault,
  hashes,
  openTestVault,
  snapshot,
  workspaceOf,
} from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const read = (folder: string, path: string) => readFileSync(join(folder, path), "utf8");

async function idOf(vault: Vault, title: string): Promise<string> {
  const tree = await vault.store.listTree(vault.workspaceId, { includeDeleted: true });
  const found = tree.find((t) => t.title === title);
  if (!found) throw new Error(`No document "${title}"`);
  return found.id;
}

// A database's definition without timestamps and sort keys, for comparisons.
async function definitionOf(vault: Vault, id: string) {
  const def = (await vault.runtime.ops.database.get({ id })) as DatabaseDefinition;
  return {
    config: def.database.config,
    properties: def.properties.map(({ id, name, type, key, config }) => ({
      id,
      name,
      type,
      key,
      config,
    })),
    views: def.views.map(({ id, name, type, config }) => ({ id, name, type, config })),
  };
}

// Two databases: Books, and Tasks with a select, a number and a relation to Books, two views.
async function seed(vault: Vault) {
  const ops = vault.runtime.ops;
  const ws = vault.workspaceId;
  const books = await ops.database.create({ workspaceId: ws, title: "Books" });
  const dune = await ops.database.createRow({ databaseId: books.database.id, title: "Dune" });
  const tasks = await ops.database.create({ workspaceId: ws, title: "Tasks" });
  const status = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Status",
    type: "select",
    config: {
      options: [
        { name: "Todo", color: "gray" },
        { name: "Done", color: "green" },
      ],
    },
  });
  const points = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Points",
    type: "number",
  });
  const book = await ops.database.addProperty({
    databaseId: tasks.database.id,
    name: "Book",
    type: "relation",
    config: { relation: { databaseId: books.database.id } },
  });
  await ops.database.createView({ databaseId: tasks.database.id, name: "Board", type: "board" });
  const read1 = await ops.database.createRow({
    databaseId: tasks.database.id,
    title: "Read it",
    values: { [status.id]: "Todo", [points.id]: 3, [book.id]: [dune.id] },
  });
  const write = await ops.database.createRow({ databaseId: tasks.database.id, title: "Write it" });
  await ops.database.moveRow({ rowId: write.id, beforeId: read1.id });
  return { books, dune, tasks, status, points, book, read: read1, write };
}

describe("databases created in Lydie", () => {
  test("live as a folder with <Folder>.base and rows whose frontmatter holds the values", async () => {
    const folder = fixtureVault({ "Home.md": "Embedded: ![[Tasks.base]]\n" });
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    expect(existsSync(join(folder, "Tasks.md"))).toBe(false);
    const base = parseYaml(read(folder, "Tasks/Tasks.base")) as {
      filters: unknown;
      views: { name: string }[];
      lydie: { id: string };
    };
    expect(base.lydie.id).toBe(s.tasks.database.id);
    expect(JSON.stringify(base.filters)).toContain('file.inFolder(\\"Tasks\\")');
    expect(base.views.map((v) => v.name)).toEqual([s.tasks.views[0]!.name, "Board"]);
    const row = read(folder, "Tasks/Read it.md");
    expect(row).toContain("Status: Todo\n");
    expect(row).toContain("Points: 3\n");
    expect(row).toContain('Book:\n  - "[[Books/Dune]]"\n');
    // The database stores ids; the file stores links.
    const doc = (await vault.store.getDoc(s.read.id))!.document;
    expect(doc.properties.Book).toEqual([s.dune.id]);
    // Manual row order is recorded.
    expect(JSON.parse(read(folder, ".lydie/order.json")).Tasks).toEqual(["Write it", "Read it"]);
  });

  test("the .base file is only rewritten when it changes", async () => {
    const folder = fixtureVault({});
    const writes: string[] = [];
    const vault = await openTestVault(folder, {
      hooks: { beforeRename: (_temp, target) => void writes.push(target) },
    });
    const s = await seed(vault);
    await vault.bridge.idle();
    const seeded = writes.filter((p) => p.endsWith("Tasks.base")).length;
    expect(seeded).toBeGreaterThan(0);
    await vault.runtime.ops.database.setValues({
      databaseId: s.tasks.database.id,
      rowIds: [s.read.id],
      set: { [s.points.id]: 5 },
    });
    await vault.bridge.rescan([""]);
    expect(writes.filter((p) => p.endsWith("Tasks.base")).length).toBe(seeded);
    expect(read(folder, "Tasks/Read it.md")).toContain("Points: 5\n");
  });

  test("a collection's source lives in its .base and comes back from a rebuild", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    const source = { connector: "letterboxd", settings: { username: "dave" } };
    await vault.runtime.ops.database.update({ id: s.books.database.id, source });
    const base = parseYaml(read(folder, "Books/Books.base")) as { lydie: { source: unknown } };
    expect(base.lydie.source).toEqual(source);
    await vault.close();
    rmSync(vault.databasePath);

    const rebuilt = await openTestVault(folder);
    expect((await definitionOf(rebuilt, s.books.database.id)).config.source).toEqual(source);
    await rebuilt.runtime.ops.database.update({ id: s.books.database.id, source: null });
    const after = parseYaml(read(folder, "Books/Books.base")) as { lydie: { source?: unknown } };
    expect(after.lydie.source).toBeUndefined();
  });

  test("renaming a database renames its folder and .base and rewrites embeds and relation links", async () => {
    const folder = fixtureVault({
      "Home.md": "Embedded: ![[Books.base]] and ![[Books.base#Table]]\n",
    });
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    await vault.runtime.ops.doc.rename({ id: s.books.database.id, title: "Library" });
    expect(readdirSync(join(folder, "Library")).sort()).toEqual(["Dune.md", "Library.base"]);
    expect(existsSync(join(folder, "Books"))).toBe(false);
    expect(read(folder, "Library/Library.base")).toContain('file.inFolder("Library")');
    expect(read(folder, "Home.md")).toBe(
      "Embedded: ![[Library.base]] and ![[Library.base#Table]]\n",
    );
    expect(read(folder, "Tasks/Read it.md")).toContain('"[[Library/Dune]]"');
    await vault.runtime.ops.doc.rename({ id: s.dune.id, title: "Dune Messiah" });
    expect(read(folder, "Tasks/Read it.md")).toContain('"[[Library/Dune Messiah]]"');
  });

  test("an embed by path still shows its collection, of two with one name, after a rename", async () => {
    const folder = fixtureVault({ "Work.md": "", "Play.md": "", "Home.md": "" });
    const vault = await openTestVault(folder);
    const { ops } = vault.runtime;
    const make = async (parent: string, title: string) =>
      (
        await ops.database.create({
          workspaceId: vault.workspaceId,
          parentId: await idOf(vault, parent),
          title,
        })
      ).database.id;
    await make("Play", "Library");
    const books = await make("Work", "Books");
    const home = await idOf(vault, "Home");
    await ops.doc.update({ id: home, markdown: "![[Work/Books.base]]\n" });
    await ops.doc.rename({ id: books, title: "Library" });
    expect(read(folder, "Home.md")).toBe("![[Work/Library/Library.base]]\n");
    // The same path in a page written by another program.
    writeFileSync(join(folder, "Other.md"), "![[Work/Library/Library.base]]\n");
    await vault.bridge.rescan(["Other.md"]);
    for (const page of [home, await idOf(vault, "Other")]) {
      const { links } = await ops.doc.outgoingLinks({ id: page });
      expect(links.map((l) => l.target?.id)).toEqual([books]);
    }
  });

  test("turning a database into a page moves its .base to the trash; restoring writes it again", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    await vault.runtime.ops.database.delete({ id: s.books.database.id });
    expect(existsSync(join(folder, "Books/Books.base"))).toBe(false);
    expect(existsSync(join(folder, ".trash/Books/Books.base"))).toBe(true);
    expect(existsSync(join(folder, "Books/Dune.md"))).toBe(true);
    await vault.runtime.ops.database.restore({ id: s.books.database.id });
    expect(existsSync(join(folder, "Books/Books.base"))).toBe(true);
  });
});

describe(".base files from disk", () => {
  const OBSIDIAN_BASE =
    'filters:\n  and:\n    - file.inFolder("Reading")\nproperties:\n  note.author:\n    displayName: Author\n' +
    "views:\n  - type: table\n    name: All books\n    order:\n      - file.name\n      - author\n      - rating\n" +
    "  - type: cards\n    name: Gallery\n";

  test("a folder with <Folder>.base becomes a database; opening and closing writes nothing", async () => {
    const folder = fixtureVault({
      "Reading/Reading.base": OBSIDIAN_BASE,
      "Reading/Dune.md": "---\nauthor: Frank Herbert\nrating: 5\n---\nA desert.\n",
      "Reading/Emma.md": "---\nauthor: Jane Austen\nrating: 4\n---\n",
      "Other.base": "views:\n  - type: table\n    name: Everything\n",
      "Home.md": "![[Reading.base]]\n",
    });
    const before = hashes(folder);
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Reading");
    const def = await definitionOf(vault, id);
    expect(def.views.map((v) => [v.name, v.type])).toEqual([
      ["All books", "table"],
      // Lydie has no gallery: a Bases cards view opens as a table.
      ["Gallery", "table"],
    ]);
    expect(def.properties.map((p) => p.name)).toEqual(expect.arrayContaining(["Author"]));
    const result = await vault.runtime.ops.database.query({ databaseId: id });
    expect(result.rows.map((r) => r.title).sort()).toEqual(["Dune", "Emma"]);
    // The root-level Other.base is not a database: no folder carries it.
    expect(
      (await vault.runtime.ops.database.list({ workspaceId: vault.workspaceId })).databases,
    ).toHaveLength(1);
    await vault.close();
    expect(hashes(folder)).toEqual(before);

    // Reopening (database kept) and rebuilding (database deleted) give the same definition.
    const again = await openTestVault(folder);
    expect(await definitionOf(again, id)).toEqual(def);
    await again.close();
    expect(hashes(folder)).toEqual(before);
  });

  test("edits made in Obsidian win, deleting the .base turns the folder back into pages", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    const path = join(folder, "Tasks/Tasks.base");
    const viewIds = (await definitionOf(vault, s.tasks.database.id)).views.map((v) => v.id);
    const yaml = parseYaml(read(folder, "Tasks/Tasks.base")) as { views: { name: string }[] };
    yaml.views[1]!.name = "Kanban";
    writeFileSync(path, stringifyYaml(yaml));
    await vault.bridge.rescan(["Tasks/Tasks.base"]);
    const def = await definitionOf(vault, s.tasks.database.id);
    expect(def.views.map((v) => v.name)).toEqual([s.tasks.views[0]!.name, "Kanban"]);
    // Ids survive (the lydie block is still there).
    expect(def.views.map((v) => v.id)).toEqual(viewIds);

    rmSync(path);
    await vault.bridge.rescan(["Tasks/Tasks.base"]);
    expect(
      (await vault.runtime.ops.database.list({ workspaceId: vault.workspaceId })).databases.map(
        (d) => d.title,
      ),
    ).toEqual(["Books"]);
    expect(existsSync(join(folder, "Tasks/Read it.md"))).toBe(true);
  });

  // Another program renames the board, sorts it and adds a column to the table's hidden ones.
  function editElsewhere(folder: string) {
    const path = "Tasks/Tasks.base";
    const yaml = parseYaml(read(folder, path)) as {
      views: Record<string, unknown>[];
      properties: Record<string, { displayName: string }>;
    };
    yaml.views[1]!.name = "Kanban";
    yaml.views[1]!.sort = [{ property: "note.Points", direction: "DESC" }];
    yaml.properties["note.Points"]!.displayName = "Estimate";
    writeFileSync(join(folder, path), stringifyYaml(yaml));
  }

  // What both edits leave, in the database, in the file and after a rebuild.
  async function expectBoth(vault: Vault, folder: string, s: Awaited<ReturnType<typeof seed>>) {
    const id = s.tasks.database.id;
    const check = async (v: Vault) => {
      const def = await definitionOf(v, id);
      expect(def.properties.map((p) => p.name)).toEqual([
        "Name",
        "Status",
        "Estimate",
        "Book",
        "Due",
      ]);
      expect(def.views.map((view) => view.name)).toEqual([s.tasks.views[0]!.name, "Kanban"]);
      expect(def.views[1]!.config.sorts).toEqual([{ propertyId: s.points.id, direction: "desc" }]);
      expect(def.views[1]!.config.limit).toBe(5);
    };
    await check(vault);
    const file = parseYaml(read(folder, "Tasks/Tasks.base")) as {
      views: { name: string; limit?: number }[];
      properties: Record<string, unknown>;
    };
    expect(file.views[1]).toMatchObject({ name: "Kanban", limit: 5 });
    expect(Object.keys(file.properties)).toContain("note.Due");
    await vault.close();
    await check(await openTestVault(folder));
  }

  const editHere = async (vault: Vault, s: Awaited<ReturnType<typeof seed>>) => {
    const databaseId = s.tasks.database.id;
    const board = (await definitionOf(vault, databaseId)).views[1]!;
    await vault.runtime.transaction("Edit", async (ops) => {
      await ops.database.addProperty({ databaseId, name: "Due", type: "date" });
      await ops.database.updateView({ id: board.id, config: { limit: 5 } });
    });
  };

  test("a .base edited elsewhere and not seen yet is merged with an edit made in Lydie", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    editElsewhere(folder);
    await editHere(vault, s);
    await expectBoth(vault, folder, s);
  });

  test("a .base read while an edit made in Lydie waits to be written is merged with it", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    editElsewhere(folder);
    // The edit commits while the rescan is on its way to the file.
    const handle = vault.bridge.handleEvents.bind(vault.bridge);
    const release = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<void>();
    const events = spyOn(vault.bridge, "handleEvents").mockImplementation(async (es) => {
      events.mockRestore();
      committed.resolve();
      await release.promise;
      return handle(es);
    });
    const edit = editHere(vault, s);
    await committed.promise;
    await vault.bridge.rescan(["Tasks/Tasks.base"]);
    release.resolve();
    await edit;
    await expectBoth(vault, folder, s);
  });

  test("a database folder renamed by another program keeps its database and gets its .base renamed", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    renameSync(join(folder, "Tasks"), join(folder, "Chores"));
    await vault.bridge.rescan(["Tasks", "Chores"]);
    expect(await idOf(vault, "Chores")).toBe(s.tasks.database.id);
    expect(readdirSync(join(folder, "Chores")).filter((n) => n.endsWith(".base"))).toEqual([
      "Chores.base",
    ]);
    expect(read(folder, "Chores/Chores.base")).toContain('file.inFolder("Chores")');
    expect((await definitionOf(vault, s.tasks.database.id)).views).toHaveLength(2);
  });
});

describe(".base files kept outside their folder", () => {
  const base = (folder: string, view: string) =>
    `filters:\n  and:\n    - file.inFolder("${folder}")\nviews:\n  - type: table\n    name: ${view}\n`;
  const databases = async (vault: Vault) =>
    (await vault.runtime.ops.database.list({ workspaceId: vault.workspaceId })).databases
      .map((d) => d.title)
      .sort();
  const baseFiles = (folder: string) =>
    Object.keys(hashes(folder))
      .filter((path) => path.endsWith(".base"))
      .sort();

  test("the folder its filter names becomes a database; opening and closing writes nothing", async () => {
    const folder = fixtureVault({
      "Bases/Books.base": base("Reading", "All books"),
      // A second file over the same folder, and one over no folder, are left alone.
      "Views/Shelf.base": base("Reading", "Shelf"),
      "Views/Tagged.base":
        'filters:\n  and:\n    - file.hasTag("book")\nviews:\n  - type: table\n    name: Tagged\n',
      "Reading/Dune.md": "---\nrating: 5\n---\n",
      // At the top of the vault, with the filter as one statement.
      "Films.base":
        'filters: file.inFolder("Watching/")\nviews:\n  - type: table\n    name: Seen\n',
      "Watching/Alien.md": "",
    });
    const before = hashes(folder);
    const vault = await openTestVault(folder);
    expect(await databases(vault)).toEqual(["Reading", "Watching"]);
    const id = await idOf(vault, "Reading");
    const def = await definitionOf(vault, id);
    expect(def.views.map((v) => v.name)).toEqual(["All books"]);
    const rows = await vault.runtime.ops.database.query({ databaseId: id });
    expect(rows.rows.map((r) => r.title)).toEqual(["Dune"]);
    const films = await definitionOf(vault, await idOf(vault, "Watching"));
    expect(films.views.map((v) => v.name)).toEqual(["Seen"]);
    await vault.bridge.rescan([""]);
    expect(await databases(vault)).toEqual(["Reading", "Watching"]);
    await vault.close();
    expect(hashes(folder)).toEqual(before);

    rmSync(vault.databasePath);
    const rebuilt = await openTestVault(folder);
    expect(await definitionOf(rebuilt, id)).toEqual(def);
    await rebuilt.close();
    expect(hashes(folder)).toEqual(before);
  });

  test("Lydie writes the file where it is, through edits, a rename of the folder and a reopen", async () => {
    const folder = fixtureVault({
      "Bases/Books.base": base("Reading", "All books"),
      "Reading/Dune.md": "",
      "Home.md": "![[Books.base]]\n",
    });
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Reading");
    const view = (await definitionOf(vault, id)).views[0]!;
    await vault.runtime.ops.database.renameView({ id: view.id, name: "Everything" });
    expect(baseFiles(folder)).toEqual(["Bases/Books.base"]);
    expect(read(folder, "Bases/Books.base")).toContain("name: Everything");

    await vault.runtime.ops.doc.rename({ id, title: "Library" });
    expect(baseFiles(folder)).toEqual(["Bases/Books.base"]);
    expect(read(folder, "Bases/Books.base")).toContain('file.inFolder("Library")');
    // The embed names the file, which kept its name.
    expect(read(folder, "Home.md")).toBe("![[Books.base]]\n");

    // The folder that holds the file moves: the file is still the database's.
    await vault.runtime.ops.doc.rename({ id: await idOf(vault, "Bases"), title: "Views" });
    await vault.runtime.ops.database.renameView({ id: view.id, name: "All" });
    expect(baseFiles(folder)).toEqual(["Views/Books.base"]);
    expect(read(folder, "Views/Books.base")).toContain("name: All");
    await vault.close();

    const again = await openTestVault(folder);
    expect(await databases(again)).toEqual(["Library"]);
    expect((await definitionOf(again, id)).views.map((v) => [v.id, v.name])).toEqual([
      [view.id, "All"],
    ]);
    expect(baseFiles(folder)).toEqual(["Views/Books.base"]);
  });

  test("the database follows the file: edited, moved and deleted by another program", async () => {
    const folder = fixtureVault({
      "Bases/Books.base": base("Reading", "All books"),
      "Reading/Dune.md": "",
    });
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Reading");
    writeFileSync(join(folder, "Bases/Books.base"), base("Reading", "Shelf"));
    await vault.bridge.rescan(["Bases/Books.base"]);
    expect((await definitionOf(vault, id)).views.map((v) => v.name)).toEqual(["Shelf"]);

    // Moved to the top of the vault, then into the folder under its name: one database throughout.
    renameSync(join(folder, "Bases/Books.base"), join(folder, "Books.base"));
    await vault.bridge.rescan(["Bases/Books.base", "Books.base"]);
    renameSync(join(folder, "Books.base"), join(folder, "Reading/Reading.base"));
    await vault.bridge.rescan(["Books.base", "Reading/Reading.base"]);
    expect(await databases(vault)).toEqual(["Reading"]);
    expect((await definitionOf(vault, id)).views.map((v) => v.name)).toEqual(["Shelf"]);
    await vault.runtime.ops.database.createView({ databaseId: id, name: "Board", type: "board" });
    expect(baseFiles(folder)).toEqual(["Reading/Reading.base"]);

    renameSync(join(folder, "Reading/Reading.base"), join(folder, "Bases/Books.base"));
    await vault.bridge.rescan(["Reading/Reading.base", "Bases/Books.base"]);
    expect((await definitionOf(vault, id)).views.map((v) => v.name)).toEqual(["Shelf", "Board"]);

    rmSync(join(folder, "Bases/Books.base"));
    await vault.bridge.rescan(["Bases/Books.base"]);
    expect(await databases(vault)).toEqual([]);
    expect(existsSync(join(folder, "Reading/Dune.md"))).toBe(true);
    expect(baseFiles(folder)).toEqual([]);
  });

  test("a database's own file renamed in its folder keeps its name, also when the folder is renamed", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    renameSync(join(folder, "Tasks/Tasks.base"), join(folder, "Tasks/Board.base"));
    await vault.bridge.rescan(["Tasks/Tasks.base", "Tasks/Board.base"]);
    expect((await definitionOf(vault, s.tasks.database.id)).views).toHaveLength(2);
    await vault.runtime.ops.database.renameView({ id: s.tasks.views[0]!.id, name: "Everything" });
    expect(baseFiles(folder)).toEqual(["Books/Books.base", "Tasks/Board.base"]);

    renameSync(join(folder, "Tasks"), join(folder, "Chores"));
    await vault.bridge.rescan(["Tasks", "Chores"]);
    expect(await idOf(vault, "Chores")).toBe(s.tasks.database.id);
    expect(baseFiles(folder)).toEqual(["Books/Books.base", "Chores/Board.base"]);
    expect(read(folder, "Chores/Board.base")).toContain('file.inFolder("Chores")');
    expect((await definitionOf(vault, s.tasks.database.id)).views).toHaveLength(2);
  });
});

describe("rebuild rule with databases", () => {
  test("deleting the database file and reopening gives identical databases, values and order", async () => {
    const folder = fixtureVault({ "Home.md": "![[Tasks.base]]\n" });
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    await vault.runtime.ops.database.renameView({ id: s.tasks.views[0]!.id, name: "Everything" });
    const ids = [s.books.database.id, s.tasks.database.id];
    const defs = await Promise.all(ids.map((id) => definitionOf(vault, id)));
    // A database in the trash comes back from the rebuild as a database (LYD-214).
    await vault.runtime.ops.doc.delete({ id: s.books.database.id });
    const ws = await workspaceOf(vault);
    const rows = await vault.runtime.ops.database.query({ databaseId: s.tasks.database.id });
    const disk = snapshot(folder, { lydie: true });
    await vault.close();
    rmSync(vault.databasePath);

    const rebuilt = await openTestVault(folder);
    expect(await definitionOf(rebuilt, s.tasks.database.id)).toEqual(defs[1]!);
    expect(await workspaceOf(rebuilt)).toEqual(ws);
    const rebuiltRows = await rebuilt.runtime.ops.database.query({
      databaseId: s.tasks.database.id,
    });
    expect(rebuiltRows.rows.map((r) => [r.id, r.title, r.properties])).toEqual(
      rows.rows.map((r) => [r.id, r.title, r.properties]),
    );
    expect(snapshot(folder, { lydie: true })).toEqual(disk);
    await rebuilt.runtime.ops.doc.restore({ id: s.books.database.id });
    expect(await definitionOf(rebuilt, s.books.database.id)).toEqual(defs[0]!);
    expect(existsSync(join(folder, "Books/Books.base"))).toBe(true);
  });

  test("relations follow a database folder that got another id (indexed without .lydie/ids.json)", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    await vault.close();
    rmSync(vault.databasePath);
    // As a copy without `.lydie/`, or a folder indexed while another Lydie was still writing it:
    // the folders get ids derived from their paths, not the ones the .base files use.
    rmSync(join(folder, ".lydie/ids.json"));

    const reopened = await openTestVault(folder);
    const books = await idOf(reopened, "Books");
    const tasks = await idOf(reopened, "Tasks");
    expect(books).not.toBe(s.books.database.id);
    const def = (await reopened.runtime.ops.database.get({ id: tasks })) as DatabaseDefinition;
    const relation = def.properties.find((p) => p.id === s.book.id)!;
    expect(relation.config.relation?.databaseId).toBe(books);
    // The .base file is corrected, so the next open agrees without looking again.
    expect(read(folder, "Tasks/Tasks.base")).toContain(`databaseId: ${books}`);
    const rows = await reopened.runtime.ops.database.query({ databaseId: tasks });
    const row = rows.rows.find((r) => r.title === "Read it")!;
    expect(row.properties.Book).toEqual([s.dune.id]);
    // The type change from the bug report: undo restores the relation.
    await reopened.runtime.ops.database.changePropertyType({ id: s.book.id, type: "status" });
    expect(await reopened.runtime.history.undo()).toBe(true);
  });

  test("relations follow a database whose folder arrives after the folder relating to it", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    await vault.close();
    rmSync(vault.databasePath);
    rmSync(join(folder, ".lydie/ids.json"));
    // Tasks is read while Books is not there yet (another program still writing the folder).
    renameSync(join(folder, "Books"), join(folder, "..", `Books-${s.books.database.id}`));

    const reopened = await openTestVault(folder);
    const tasks = await idOf(reopened, "Tasks");
    renameSync(join(folder, "..", `Books-${s.books.database.id}`), join(folder, "Books"));
    await reopened.bridge.rescan();
    await reopened.bridge.idle();
    const books = await idOf(reopened, "Books");
    const def = (await reopened.runtime.ops.database.get({ id: tasks })) as DatabaseDefinition;
    expect(def.properties.find((p) => p.id === s.book.id)!.config.relation?.databaseId).toBe(books);
    expect(read(folder, "Tasks/Tasks.base")).toContain(`databaseId: ${books}`);
    // The row read while Books was missing kept its link as written; it resolves now.
    const rows = await reopened.runtime.ops.database.query({ databaseId: tasks });
    expect(rows.rows.find((r) => r.title === "Read it")!.properties.Book).toEqual([s.dune.id]);
    expect(read(folder, "Tasks/Read it.md")).toContain('Book:\n  - "[[Books/Dune]]"\n');
  });

  test("relation values written as links resolve whenever the document they name arrives", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    const book = async (title: string) => {
      const rows = await vault.runtime.ops.database.query({ databaseId: s.tasks.database.id });
      return rows.rows.find((r) => r.title === title)!.properties.Book;
    };
    // Rows written by another program, naming books that are not there yet (by path, by title).
    writeFileSync(join(folder, "Tasks/Later.md"), '---\nBook:\n  - "[[Books/Neuromancer]]"\n---\n');
    writeFileSync(join(folder, "Tasks/Bare.md"), '---\nBook:\n  - "[[snow crash]]"\n---\n');
    await vault.bridge.rescan(["Tasks/Later.md", "Tasks/Bare.md"]);
    expect(await book("Later")).toEqual(["[[Books/Neuromancer]]"]);
    // Something else arrives: nothing to resolve.
    writeFileSync(join(folder, "Other.md"), "x\n");
    await vault.bridge.rescan(["Other.md"]);
    expect(await book("Later")).toEqual(["[[Books/Neuromancer]]"]);

    writeFileSync(join(folder, "Books/Neuromancer.md"), "n\n");
    await vault.bridge.rescan(["Books/Neuromancer.md"]);
    expect(await book("Later")).toEqual([await idOf(vault, "Neuromancer")]);
    expect(await book("Bare")).toEqual(["[[snow crash]]"]);
    writeFileSync(join(folder, "Books/Snow Crash.md"), "s\n");
    await vault.bridge.rescan(["Books/Snow Crash.md"]);
    expect(await book("Bare")).toEqual([await idOf(vault, "Snow Crash")]);
  });

  test("two-way relations meet again when one side's folder arrives later", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const ops = vault.runtime.ops;
    const books = await ops.database.create({ workspaceId: vault.workspaceId, title: "Books" });
    const tasks = await ops.database.create({ workspaceId: vault.workspaceId, title: "Tasks" });
    const book = await ops.database.addProperty({
      databaseId: tasks.database.id,
      name: "Book",
      type: "relation",
      reverseName: "Tasks",
      config: { relation: { databaseId: books.database.id, twoWay: true } },
    });
    const reverseId = book.config.relation!.reversePropertyId!;
    await vault.close();
    rmSync(vault.databasePath);
    rmSync(join(folder, ".lydie/ids.json"));
    const away = join(folder, "..", `Books-${books.database.id}`);
    renameSync(join(folder, "Books"), away);

    const reopened = await openTestVault(folder);
    // An edit writes Tasks.base with this folder's id: the id Books' file uses for Tasks is gone.
    await reopened.runtime.ops.database.renameView({ id: tasks.views[0]!.id, name: "Everything" });
    await reopened.bridge.idle();
    expect(read(folder, "Tasks/Tasks.base")).not.toContain(tasks.database.id);
    renameSync(away, join(folder, "Books"));
    await reopened.bridge.rescan();
    await reopened.bridge.idle();
    const tasksId = await idOf(reopened, "Tasks");
    const booksId = await idOf(reopened, "Books");
    const target = async (db: string, property: string) =>
      ((await reopened.runtime.ops.database.get({ id: db })) as DatabaseDefinition).properties.find(
        (p) => p.id === property,
      )!.config.relation?.databaseId;
    expect(await target(tasksId, book.id)).toBe(booksId);
    expect(await target(booksId, reverseId)).toBe(tasksId);
  });
});

test("rows that share a unique id get their own when the folder is opened, in their files too, once", async () => {
  const folder = fixtureVault({});
  const vault = await openTestVault(folder);
  const { ops } = vault.runtime;
  const { database } = await ops.database.create({
    workspaceId: vault.workspaceId,
    title: "Tasks",
  });
  const key = 'the "no"';
  const number = await ops.database.addProperty({
    databaseId: database.id,
    name: "Number",
    type: "uniqueId",
    key,
  });
  const make = async (from: Vault, title: string) =>
    (await from.runtime.ops.database.createRow({ databaseId: database.id, title })).id;
  const rowIds = [await make(vault, "A"), await make(vault, "B"), await make(vault, "C")];
  await ops.doc.delete({ id: rowIds[1]! });
  // As versions before the repair numbered them.
  await ops.database.setValues({
    databaseId: database.id,
    updates: rowIds.map((rowId) => ({ rowId, set: { [number.id]: 1 } })),
    exact: true,
  });
  await vault.bridge.idle();
  await vault.close();
  const inFile = (title: string) =>
    (parseYaml(read(folder, `Tasks/${title}.md`).split("---")[1]!) as Record<string, unknown>)[key];
  expect([inFile("A"), inFile("C")]).toEqual([1, 1]);

  const reopened = await openTestVault(folder);
  await reopened.indexed;
  await reopened.bridge.idle();
  expect([inFile("A"), inFile("C")]).toEqual([1, 3]);
  // The one in the trash has 2.
  await make(reopened, "D");
  await reopened.bridge.idle();
  expect(inFile("D")).toBe(4);
  await reopened.close();

  const before = hashes(folder);
  const again = await openTestVault(folder);
  await again.indexed;
  await again.bridge.idle();
  expect(hashes(folder)).toEqual(before);
});
