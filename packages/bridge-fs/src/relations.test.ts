// Relation values are ids in the database and `"[[path]]"` links in row frontmatter. Whatever
// moves (target, source, their folders, collections), the database keeps the ids and the files
// name where the documents are now (GitHub lydiehq/lydie#123).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fixtureVault, openTestVault } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const read = (folder: string, path: string) => readFileSync(join(folder, path), "utf8");

type Options = { body?: string; twoWay?: boolean; limit?: "one" | "many" };

// Targets (Target A, Target B), Sources with a relation `Target` → Targets and Source 1 → Target A,
// and a page Archive to move things into.
async function seed(vault: Vault, { body, twoWay = false, limit = "many" }: Options = {}) {
  const ops = vault.runtime.ops;
  const ws = vault.workspaceId;
  const targets = await ops.database.create({ workspaceId: ws, title: "Targets" });
  const a = await ops.database.createRow({ databaseId: targets.database.id, title: "Target A" });
  const b = await ops.database.createRow({ databaseId: targets.database.id, title: "Target B" });
  const sources = await ops.database.create({ workspaceId: ws, title: "Sources" });
  const relation = await ops.database.addProperty({
    databaseId: sources.database.id,
    name: "Target",
    type: "relation",
    ...(twoWay ? { reverseName: "Sources" } : {}),
    config: { relation: { databaseId: targets.database.id, twoWay, limit } },
  });
  const source = await ops.database.createRow({
    databaseId: sources.database.id,
    title: "Source 1",
    values: { [relation.id]: [a.id] },
  });
  if (body !== undefined) await ops.doc.updateBody({ id: source.id, markdown: body });
  const archive = await ops.doc.create({ workspaceId: ws, title: "Archive" });
  return { targets, sources, relation, a, b, source, archive };
}

async function propertiesOf(vault: Vault, id: string) {
  return (await vault.store.getDoc(id, { includeBody: false }))!.document.properties;
}

// The relation as the database and the file have it.
async function relationOf(vault: Vault, folder: string, id: string, key = "Target") {
  const path = vault.bridge.pathOf(id)!;
  return { value: (await propertiesOf(vault, id))[key], file: read(folder, path) };
}

const linkList = (...paths: string[]) =>
  `Target:\n${paths.map((p) => `  - "[[${p}]]"\n`).join("")}`;

describe("a relation follows its target", () => {
  const bodies: [string, string | undefined][] = [
    ["no body", undefined],
    ["a body link by title", "See [[Target A]]\n"],
    ["a body link by path", "See [[Targets/Target A]]\n"],
    ["a Markdown body link", "See [t](Targets/Target%20A.md)\n"],
  ];
  for (const [name, body] of bodies) {
    test(`renamed, with ${name}`, async () => {
      const folder = fixtureVault({});
      const vault = await openTestVault(folder);
      const s = await seed(vault, { body });
      await vault.runtime.ops.doc.rename({ id: s.a.id, title: "Target A2" });
      const { value, file } = await relationOf(vault, folder, s.source.id);
      expect(value).toEqual([s.a.id]);
      expect(file).toContain(linkList("Targets/Target A2"));
      if (body) expect(file).toContain("Target A2");
      expect(file).not.toMatch(/Target A(?!2)/);
    });

    test(`moved, with ${name}`, async () => {
      const folder = fixtureVault({});
      const vault = await openTestVault(folder);
      const s = await seed(vault, { body });
      await vault.runtime.ops.doc.move({ id: s.a.id, parentId: s.archive.id });
      const { value, file } = await relationOf(vault, folder, s.source.id);
      expect(value).toEqual([s.a.id]);
      expect(file).toContain(linkList("Archive/Target A"));
      expect(file).not.toContain("Targets/Target");
    });
  }

  test("through a rebuild after renames, with body links", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "See [[Target A]] and [t](Targets/Target%20A.md)\n" });
    await vault.runtime.ops.doc.rename({ id: s.a.id, title: "Target A2" });
    await vault.runtime.ops.doc.move({ id: s.a.id, parentId: s.archive.id });
    await vault.close();
    rmSync(vault.databasePath);
    const rebuilt = await openTestVault(folder);
    expect((await propertiesOf(rebuilt, s.source.id)).Target).toEqual([s.a.id]);
  });

  test("renamed twice in a row, and back with undo and redo", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "See [[Target A]]\n" });
    const ops = vault.runtime.ops;
    await Promise.all([
      ops.doc.rename({ id: s.a.id, title: "Target A2" }),
      ops.doc.rename({ id: s.a.id, title: "Target A3" }),
    ]);
    await ops.doc.rename({ id: s.a.id, title: "Target A4" });
    let r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toBe(
      `---\nid: ${s.source.id}\n${linkList("Targets/Target A4")}---\nSee [[Target A4]]\n`,
    );

    expect(await vault.runtime.history.undo()).toBe(true);
    r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toBe(
      `---\nid: ${s.source.id}\n${linkList("Targets/Target A3")}---\nSee [[Target A3]]\n`,
    );
    expect(await vault.runtime.history.redo()).toBe(true);
    r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target A4"));
  });

  test("when only one of several targets moves", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Target A]] [[Target B]]\n" });
    await vault.runtime.ops.database.setValues({
      databaseId: s.sources.database.id,
      rowIds: [s.source.id],
      set: { [s.relation.id]: [s.a.id, s.b.id] },
    });
    await vault.runtime.ops.doc.rename({ id: s.b.id, title: "Target B2" });
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id, s.b.id]);
    expect(r.file).toContain(linkList("Targets/Target A", "Targets/Target B2"));
  });

  test("limited to one", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Target A]]\n", limit: "one" });
    await vault.runtime.ops.doc.rename({ id: s.a.id, title: "Target A2" });
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target A2"));
  });

  test("in the trash and back, also under another name", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Target A]]\n" });
    const ops = vault.runtime.ops;
    await ops.doc.delete({ id: s.a.id });
    // The relation keeps its target in the trash, also when the row is written meanwhile.
    await ops.doc.setProperties({ id: s.source.id, set: { Note: "x" } });
    expect((await propertiesOf(vault, s.source.id)).Target).toEqual([s.a.id]);
    // Its name is taken while it is away: it comes back as "Target A 1".
    const other = await ops.database.createRow({
      databaseId: s.targets.database.id,
      title: "Target A",
    });
    await ops.doc.restore({ id: s.a.id });
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target A 1"));
    expect(other.id).not.toBe(s.a.id);
  });
});

describe("a relation follows its source", () => {
  test("renamed and moved, and the reverse side of a two-way relation follows", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Target A]]\n", twoWay: true });
    const ops = vault.runtime.ops;
    const reverse = async () => (await relationOf(vault, folder, s.a.id, "Sources")).value;
    expect(await reverse()).toEqual([s.source.id]);
    await ops.doc.rename({ id: s.source.id, title: "Source 1b" });
    await ops.doc.rename({ id: s.a.id, title: "Target A2" });
    expect(await reverse()).toEqual([s.source.id]);
    expect(read(folder, "Targets/Target A2.md")).toContain(
      'Sources:\n  - "[[Sources/Source 1b]]"\n',
    );
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target A2"));

    await ops.doc.move({ id: s.source.id, parentId: s.archive.id });
    expect(await reverse()).toEqual([s.source.id]);
    expect(read(folder, "Targets/Target A2.md")).toContain(
      'Sources:\n  - "[[Archive/Source 1b]]"\n',
    );
    expect((await propertiesOf(vault, s.source.id)).Target).toEqual([s.a.id]);
  });

  test("when a folder holding both collections moves, and when a collection is renamed", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Targets/Target A]]\n", twoWay: true });
    const ops = vault.runtime.ops;
    const shelf = await ops.doc.create({ workspaceId: vault.workspaceId, title: "Shelf" });
    await ops.doc.move({ id: s.targets.database.id, parentId: shelf.id });
    await ops.doc.move({ id: s.sources.database.id, parentId: shelf.id });
    await ops.doc.move({ id: shelf.id, parentId: s.archive.id });
    await ops.doc.rename({ id: s.targets.database.id, title: "Things" });
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toBe(
      `---\nid: ${s.source.id}\n${linkList("Archive/Shelf/Things/Target A")}---\n[[Archive/Shelf/Things/Target A]]\n`,
    );
    expect((await relationOf(vault, folder, s.a.id, "Sources")).file).toContain(
      'Sources:\n  - "[[Archive/Shelf/Sources/Source 1]]"\n',
    );
    expect((await propertiesOf(vault, s.a.id)).Sources).toEqual([s.source.id]);
  });
});

describe("Lydie's own writes", () => {
  test("never turn a relation's id into a link to nothing, also when merging another program's edit", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "See [[Target A]]\n" });
    await vault.runtime.ops.doc.rename({ id: s.a.id, title: "Target A2" });
    // An editor saves the row from a buffer it read before the rename; the bridge has not seen it.
    const path = join(folder, "Sources/Source 1.md");
    const stale = read(folder, "Sources/Source 1.md")
      .replaceAll("Target A2", "Target A")
      .replace("See", "Seen");
    writeFileSync(path, stale);
    await vault.runtime.ops.doc.setProperties({ id: s.source.id, set: { Note: "x" } });
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target A2"));
    expect(r.file).toContain("Note: x");
    expect(r.file).toContain("Seen [[Target A]]");
  });
});

describe("links to nothing in relation values", () => {
  test("resolve when Lydie gives a document that name (Obsidian's rules)", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    writeFileSync(
      join(folder, "Sources/Source 2.md"),
      '---\nTarget:\n  - "[[Targets/Target C]]"\n---\n',
    );
    writeFileSync(join(folder, "Sources/Source 3.md"), '---\nTarget:\n  - "[[Target D]]"\n---\n');
    await vault.bridge.rescan(["Sources/Source 2.md", "Sources/Source 3.md"]);
    const source2 = vault.bridge.idOf("Sources/Source 2.md")!;
    const source3 = vault.bridge.idOf("Sources/Source 3.md")!;
    expect((await propertiesOf(vault, source2)).Target).toEqual(["[[Targets/Target C]]"]);

    await vault.runtime.ops.doc.rename({ id: s.b.id, title: "Target C" });
    expect((await propertiesOf(vault, source2)).Target).toEqual([s.b.id]);
    const d = await vault.runtime.ops.database.createRow({
      databaseId: s.targets.database.id,
      title: "Target D",
    });
    expect((await propertiesOf(vault, source3)).Target).toEqual([d.id]);
    // And from then on they follow it.
    await vault.runtime.ops.doc.rename({ id: s.b.id, title: "Target C2" });
    expect((await propertiesOf(vault, source2)).Target).toEqual([s.b.id]);
    expect(read(folder, "Sources/Source 2.md")).toContain(linkList("Targets/Target C2"));
  });
});

describe("renames made by another program", () => {
  test("while open: rows that relate to the document get its new path", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault, { body: "[[Target A]]\n", twoWay: true });
    renameSync(join(folder, "Targets/Target A.md"), join(folder, "Targets/Target Z.md"));
    await vault.bridge.rescan(["Targets/Target A.md", "Targets/Target Z.md"]);
    const r = await relationOf(vault, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Targets/Target Z"));
    // An edit made in Obsidian afterwards reads the relation as the file says.
    writeFileSync(
      join(folder, "Sources/Source 1.md"),
      r.file.replace("[[Target A]]", "[[Target Z]] edited"),
    );
    await vault.bridge.rescan(["Sources/Source 1.md"]);
    expect((await propertiesOf(vault, s.source.id)).Target).toEqual([s.a.id]);
    expect((await propertiesOf(vault, s.a.id)).Sources).toEqual([s.source.id]);

    // The source moved by another program: the reverse side follows.
    renameSync(join(folder, "Sources/Source 1.md"), join(folder, "Source 1.md"));
    await vault.bridge.rescan(["Sources/Source 1.md", "Source 1.md"]);
    expect(read(folder, "Targets/Target Z.md")).toContain('Sources:\n  - "[[Source 1]]"\n');
  });

  test("while closed: the next open writes the new path", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder);
    const s = await seed(vault);
    const databasePath = vault.databasePath;
    await vault.close();
    renameSync(join(folder, "Targets"), join(folder, "Things"));
    renameSync(join(folder, "Things/Targets.base"), join(folder, "Things/Things.base"));
    const reopened = await openTestVault(folder, { databasePath });
    await reopened.bridge.idle();
    const r = await relationOf(reopened, folder, s.source.id);
    expect(r.value).toEqual([s.a.id]);
    expect(r.file).toContain(linkList("Things/Target A"));
  });
});
