// Changes made by other programs: create, modify, delete, rename and move, with and without the
// real watcher.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { readContent } from "./content.ts";
import { nodeVaultFiles } from "./node-files.ts";
import {
  cleanup,
  fixtureVault,
  openTestVault,
  tempDir,
  waitFor,
  writeFixture,
} from "./test-utils.ts";
import { openVault } from "./vault.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

async function titles(vault: Vault): Promise<string[]> {
  const tree = await vault.store.listTree(vault.workspaceId);
  return tree.map((t) => `${"  ".repeat(t.depth)}${t.title}`);
}

async function idOf(vault: Vault, title: string): Promise<string | undefined> {
  const tree = await vault.store.listTree(vault.workspaceId);
  return tree.find((t) => t.title === title)?.id;
}

describe("external changes (rescan)", () => {
  test("create, modify, delete", async () => {
    const folder = fixtureVault({ "A.md": "a\n", "B.md": "b\n" });
    const vault = await openTestVault(folder);
    writeFileSync(join(folder, "C.md"), "---\nk: v\n---\nnew [[A]]\n");
    writeFileSync(join(folder, "A.md"), "a changed\n");
    rmSync(join(folder, "B.md"));
    await vault.bridge.rescan(["C.md", "A.md", "B.md"]);
    expect(await titles(vault)).toEqual(["A", "C"]);
    const c = await vault.store.getDoc((await idOf(vault, "C"))!);
    expect(c?.document.properties).toEqual({ k: "v" });
    expect(c?.body?.markdown).toBe("new [[A]]\n");
    expect((await vault.store.backlinks((await idOf(vault, "A"))!)).length).toBe(1);
    expect((await vault.store.getDoc((await idOf(vault, "A"))!))?.body?.markdown).toBe(
      "a changed\n",
    );
    // Changes from disk are journaled as the bridge, never on an undo stack.
    expect(vault.runtime.history.canUndo()).toBe(false);
  });

  test("a rename keeps the id and links keep resolving", async () => {
    const folder = fixtureVault({ "Old.md": "body\n", "Ref.md": "[[Old]]\n" });
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Old");
    renameSync(join(folder, "Old.md"), join(folder, "New.md"));
    await vault.bridge.rescan(["Old.md", "New.md"]);
    expect(await idOf(vault, "New")).toBe(id);
    // Sticky resolution: the link text still says Old, it still points at the document.
    expect((await vault.store.backlinks(id!)).map((b) => b.targetRef)).toEqual(["Old"]);
  });

  test("a move keeps the id when the new place is reported before the old one", async () => {
    const folder = fixtureVault({
      "Note.md": "body\n",
      "Projects/One.md": "1\n",
      "Projects/Two.md": "22\n",
      "Archive/x.md": "x\n",
    });
    const vault = await openTestVault(folder);
    const note = (await idOf(vault, "Note"))!;
    const projects = (await idOf(vault, "Projects"))!;
    const one = (await idOf(vault, "One"))!;

    mkdirSync(join(folder, "Folder"));
    renameSync(join(folder, "Note.md"), join(folder, "Folder/Moved.md"));
    await vault.bridge.rescan(["Folder"]);
    await vault.bridge.rescan(["Note.md"]);
    expect(vault.bridge.pathOf(note)).toBe("Folder/Moved.md");
    expect((await vault.store.getDoc(note))?.document.title).toBe("Moved");

    renameSync(join(folder, "Projects"), join(folder, "Archive/Old"));
    await vault.bridge.rescan(["Archive/Old"]);
    await vault.bridge.rescan(["Projects"]);
    expect(await idOf(vault, "Old")).toBe(projects);
    expect(vault.bridge.pathOf(one)).toBe("Archive/Old/One.md");
  });

  test("a move keeps the id when an earlier edit is reported after it", async () => {
    const folder = fixtureVault({ "Note.md": "body\n" });
    const vault = await openTestVault(folder);
    const id = (await idOf(vault, "Note"))!;
    mkdirSync(join(folder, "Folder"));
    renameSync(join(folder, "Note.md"), join(folder, "Folder/Moved.md"));
    await vault.bridge.rescan(["Note.md"]);
    expect(vault.bridge.pathOf(id)).toBe("Folder/Moved.md");
    await vault.bridge.rescan(["Folder", "Note.md"]);
    expect(vault.bridge.pathOf(id)).toBe("Folder/Moved.md");
  });

  test("a copy is a new document, and the original keeps its id", async () => {
    const folder = fixtureVault({ "Note.md": "body\n" });
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Note");
    writeFileSync(join(folder, "Copy.md"), "body\n");
    await vault.bridge.rescan(["Copy.md"]);
    expect(await idOf(vault, "Note")).toBe(id);
    expect(await idOf(vault, "Copy")).not.toBe(id);
  });

  for (const when of ["open", "closed"] as const) {
    test(`a note without an id edited and then moved while Lydie is ${when} keeps its id and history`, async () => {
      const folder = fixtureVault({ "Note.md": "Top.\n\nBottom.\n", "Ref.md": "[[Note]]\n" });
      const databasePath = join(tempDir("lydie-db-"), "w.sqlite");
      let vault = await openTestVault(folder, { databasePath });
      const id = (await idOf(vault, "Note"))!;
      await vault.runtime.ops.doc.updateBody({ id, markdown: "Top.\n\nBottom, edited.\n" });
      const versions = (await vault.runtime.ops.doc.listVersions({ id })).versions;
      expect(versions).toHaveLength(2);
      if (when === "closed") await vault.close();

      // In place, as most editors save: the file stays the same file.
      writeFileSync(join(folder, "Note.md"), "Top, from another program.\n\nBottom, edited.\n");
      mkdirSync(join(folder, "Folder"));
      renameSync(join(folder, "Note.md"), join(folder, "Folder/Moved.md"));
      if (when === "closed") vault = await openTestVault(folder, { databasePath });
      else await vault.bridge.rescan(["Note.md", "Folder"]);

      expect(vault.bridge.pathOf(id)).toBe("Folder/Moved.md");
      expect((await vault.store.getDoc(id))?.body?.markdown).toBe(
        "Top, from another program.\n\nBottom, edited.\n",
      );
      expect((await vault.runtime.ops.doc.listVersions({ id })).versions.slice(-2)).toEqual(
        versions,
      );
      expect((await vault.store.backlinks(id)).map((b) => b.source.title)).toEqual(["Ref"]);
      expect(await titles(vault)).toEqual(["Folder", "  Moved", "Ref"]);
    });
  }

  test("a folder move keeps every id under it", async () => {
    const folder = fixtureVault({
      "Projects/One.md": "1\n",
      "Projects/Sub/Two.md": "2\n",
      "Archive/x.md": "x\n",
    });
    const vault = await openTestVault(folder);
    const ids = {
      projects: await idOf(vault, "Projects"),
      one: await idOf(vault, "One"),
      two: await idOf(vault, "Two"),
    };
    renameSync(join(folder, "Projects"), join(folder, "Archive/Old projects"));
    await vault.bridge.rescan(["Projects", "Archive/Old projects"]);
    expect(await titles(vault)).toEqual([
      "Archive",
      "  Old projects",
      "    One",
      "    Sub",
      "      Two",
      "  x",
    ]);
    expect(await idOf(vault, "Old projects")).toBe(ids.projects);
    expect(await idOf(vault, "One")).toBe(ids.one);
    expect(await idOf(vault, "Two")).toBe(ids.two);
    expect(vault.bridge.pathOf(ids.two!)).toBe("Archive/Old projects/Sub/Two.md");
  });

  test("a note added next to a folder becomes the folder's body", async () => {
    const folder = fixtureVault({ "Topic/Child.md": "c\n" });
    const vault = await openTestVault(folder);
    const id = await idOf(vault, "Topic");
    writeFileSync(join(folder, "Topic.md"), "about the topic\n");
    await vault.bridge.rescan(["Topic.md"]);
    expect(await idOf(vault, "Topic")).toBe(id);
    expect((await vault.store.getDoc(id!))?.body?.markdown).toBe("about the topic\n");
  });

  test("the bridge's own writes are not seen as external changes", async () => {
    const folder = fixtureVault({ "A.md": "a\n" });
    const vault = await openTestVault(folder);
    const id = (await idOf(vault, "A"))!;
    await vault.runtime.ops.doc.updateBody({ id, markdown: "edited\n" });
    await vault.runtime.ops.doc.rename({ id, title: "Renamed" });
    const changes: string[][] = [];
    vault.bridge.onExternalChange((c) => changes.push(c.ids));
    await vault.bridge.rescan([""]);
    expect(changes).toEqual([]);
  });
});

// The database and a file can say the same in different ways (key order, relation ids and links,
// values of a property that changed type). None of that is an operation's change: another
// program's edit is taken as it is, and a note it deletes stays deleted.
describe("a document whose file and database differ in form", () => {
  type Setup = {
    folder: string;
    vault: Vault;
    tasks: string;
    after: string;
    note: string;
    a: string;
    bee: string;
    write(path: string, text: string): Promise<void>;
    base(change: (text: string) => string): Promise<void>;
    sync(...paths: string[]): Promise<void>;
  };

  // Each leaves `path` (default: the row `Tasks/Bee.md`, related to the row A) in some state.
  const CASES: [name: string, path: string | null, prepare: (s: Setup) => Promise<unknown>][] = [
    ["a key added above", "N.md", (s) => s.write("N.md", "---\nb: 2\na: 1\n---\nbody\n")],
    ["a key added below", "N.md", (s) => s.write("N.md", "---\na: 1\nb: 2\n---\nbody\n")],
    [
      "keys that change places",
      "N.md",
      async (s) => {
        await s.write("N.md", "---\na: 1\nb: 2\nc: 3\n---\nbody\n");
        await s.write("N.md", "---\nc: 3\nb: 2\na: 1\n---\nbody\n");
      },
    ],
    [
      "a property set in Lydie, then keys changing places",
      "N.md",
      async (s) => {
        const id = s.vault.bridge.idOf("N.md")!;
        await s.vault.runtime.ops.doc.setProperties({ id, set: { z: 1, b: 2 } });
        await s.write("N.md", "---\nz: 1\nb: 2\na: 1\n---\nbody\n");
      },
    ],
    ["a key given twice", "N.md", (s) => s.write("N.md", "---\na: 1\na: 2\n---\nbody\n")],
    ["frontmatter that is not YAML", "N.md", (s) => s.write("N.md", "---\na: [1\n---\nbody\n")],
    [
      "values the database does not hold",
      "N.md",
      (s) => s.write("N.md", "---\nn: {x: 1}\na: 1\nl: [1, 2]\n---\nbody\n"),
    ],
    ["CRLF", "N.md", (s) => s.write("N.md", "---\r\nb: 2\r\na: 1\r\n---\r\none\r\ntwo\r\n")],
    [
      "CRLF, changed in Lydie",
      "N.md",
      async (s) => {
        await s.write("N.md", "---\r\nb: 2\r\na: 1\r\n---\r\none\r\ntwo\r\n");
        const id = s.vault.bridge.idOf("N.md")!;
        await s.vault.runtime.ops.doc.updateBody({ id, markdown: "one\nthree" });
      },
    ],
    ["a byte order mark", "N.md", (s) => s.write("N.md", "\uFEFF---\nb: 2\na: 1\n---\nbody\n")],
    ["an empty file", "N.md", (s) => s.write("N.md", "")],
    ["no body", "N.md", (s) => s.write("N.md", "---\nb: 2\na: 1\n---")],
    ["a relation", null, async () => {}],
    [
      "a relation, moved out of its collection",
      "Bee.md",
      async (s) => {
        renameSync(join(s.folder, "Tasks/Bee.md"), join(s.folder, "Bee.md"));
        await s.sync("Tasks/Bee.md", "Bee.md");
      },
    ],
    [
      "a relation, moved out of its collection in Lydie",
      "Bee.md",
      (s) => s.vault.runtime.ops.doc.move({ id: s.bee, parentId: null }),
    ],
    [
      "a relation, its collection's file deleted",
      null,
      async (s) => {
        rmSync(join(s.folder, "Tasks/Tasks.base"));
        await s.sync("Tasks/Tasks.base");
      },
    ],
    [
      "a relation removed from the collection in Lydie",
      null,
      (s) => s.vault.runtime.ops.database.deleteProperty({ id: s.after }),
    ],
    [
      "a relation removed and brought back in Lydie",
      null,
      async (s) => {
        await s.vault.runtime.ops.database.deleteProperty({ id: s.after });
        await s.vault.runtime.ops.database.restoreProperty({ id: s.after });
      },
    ],
    [
      "a relation removed through the collection's file",
      null,
      (s) =>
        s.base((text) => {
          const yaml = parseYaml(text) as {
            properties: Record<string, unknown>;
            views: { order: string[] }[];
            lydie: { properties: { ref: string }[] };
          };
          delete yaml.properties["note.After"];
          yaml.views[0]!.order = yaml.views[0]!.order.filter((ref) => ref !== "note.After");
          yaml.lydie.properties = yaml.lydie.properties.filter((p) => p.ref !== "note.After");
          return stringifyYaml(yaml);
        }),
    ],
    [
      "a relation made text through the collection's file",
      null,
      (s) =>
        s.base((text) =>
          text.replace(/type: relation\n +relation:\n(?: {8}.*\n)+/, "type: text\n"),
        ),
    ],
    [
      "a text property made a relation through the collection's file",
      null,
      async (s) => {
        await s.vault.runtime.ops.database.changePropertyType({ id: s.after, type: "text" });
        await s.write("Tasks/Bee.md", '---\nAfter:\n  - "[[Tasks/A]]"\nNote: n\n---\nbee\n');
        await s.base((text) =>
          text.replace(
            /(ref: note\.After\n +)type: text\n/,
            `$1type: relation\n      relation:\n        databaseId: ${s.tasks}\n`,
          ),
        );
      },
    ],
    [
      "a relation made text in Lydie",
      null,
      (s) => s.vault.runtime.ops.database.changePropertyType({ id: s.after, type: "text" }),
    ],
    [
      "a relation made text without converting, and back",
      null,
      async (s) => {
        const change = s.vault.runtime.ops.database.changePropertyType;
        await change({ id: s.after, type: "text", convert: false });
        await change({
          id: s.after,
          type: "relation",
          config: { relation: { databaseId: s.tasks } },
          convert: false,
        });
      },
    ],
    [
      "a relation added in Lydie over links already in the file",
      null,
      async (s) => {
        await s.write("Tasks/Bee.md", '---\nNote: n\nAlso:\n  - "[[Tasks/A]]"\n---\nbee\n');
        await s.vault.runtime.ops.database.addProperty({
          databaseId: s.tasks,
          name: "Also",
          type: "relation",
          config: { relation: { databaseId: s.tasks } },
        });
      },
    ],
    [
      "a files property over links already in the file",
      null,
      async (s) => {
        await s.write("Tasks/Bee.md", '---\nNote: n\nDocs:\n  - "[[Tasks/A]]"\n---\nbee\n');
        const docs = await s.vault.runtime.ops.database.addProperty({
          databaseId: s.tasks,
          name: "Docs",
          type: "files",
        });
        await s.vault.runtime.ops.database.deleteProperty({ id: docs.id });
      },
    ],
    [
      "a relation whose target is renamed in Lydie",
      null,
      (s) => s.vault.runtime.ops.doc.rename({ id: s.a, title: "Renamed" }),
    ],
    [
      "a relation whose target is renamed by another program",
      null,
      async (s) => {
        renameSync(join(s.folder, "Tasks/A.md"), join(s.folder, "Tasks/Renamed.md"));
        await s.sync("Tasks/A.md", "Tasks/Renamed.md");
      },
    ],
    [
      "a relation whose target is in the trash",
      null,
      (s) => s.vault.runtime.ops.doc.delete({ id: s.a }),
    ],
    [
      "a relation whose target is purged",
      null,
      async (s) => {
        await s.vault.runtime.ops.doc.delete({ id: s.a });
        await s.vault.runtime.ops.doc.purge({ id: s.a });
      },
    ],
    [
      "a relation whose target another program deleted",
      null,
      async (s) => {
        rmSync(join(s.folder, "Tasks/A.md"));
        await s.sync("Tasks/A.md");
      },
    ],
    [
      "a relation to a row that arrives later",
      null,
      async (s) => {
        await s.write("Tasks/Bee.md", '---\nNote: n\nAfter:\n  - "[[Late]]"\n---\nbee\n');
        await s.write("Tasks/Late.md", "late\n");
      },
    ],
    [
      "a folder that got a note, inside it a note",
      "Topic/Child.md",
      async (s) => {
        await s.write("Topic/Child.md", "child\n");
        await s.write("Topic.md", "---\nb: 2\na: 1\n---\nabout\n");
      },
    ],
  ];

  // Seeded once and copied per test, folder and database together so the ids carry over.
  let seed = "";
  let ids = { tasks: "", after: "", note: "", a: "", bee: "" };

  beforeAll(async () => {
    seed = realpathSync(mkdtempSync(join(tmpdir(), "lydie-seed-")));
    const folder = join(seed, "vault");
    writeFixture(folder, "N.md", "---\na: 1\n---\nbody\n");
    writeFixture(folder, "Other.md", "x\n");
    const vault = await openVault({
      folder,
      databasePath: join(seed, "db", "w.sqlite"),
      watch: false,
    });
    const { ops } = vault.runtime;
    const { database } = await ops.database.create({
      workspaceId: vault.workspaceId,
      title: "Tasks",
    });
    const databaseId = database.id;
    const after = await ops.database.addProperty({
      databaseId,
      name: "After",
      type: "relation",
      config: { relation: { databaseId } },
    });
    const note = await ops.database.addProperty({ databaseId, name: "Note", type: "text" });
    const a = await ops.database.createRow({ databaseId, title: "A", values: { [note.id]: "n" } });
    const bee = await ops.database.createRow({
      databaseId,
      title: "Bee",
      values: { [note.id]: "n", [after.id]: [a.id] },
    });
    ids = { tasks: databaseId, after: after.id, note: note.id, a: a.id, bee: bee.id };
    await vault.close();
  });

  afterAll(() => rmSync(seed, { recursive: true, force: true }));

  async function setup(): Promise<Setup & { reopen(): Promise<void> }> {
    const root = tempDir();
    cpSync(seed, root, { recursive: true, preserveTimestamps: true });
    const folder = join(root, "vault");
    const open = () => openTestVault(folder, { databasePath: join(root, "db", "w.sqlite") });
    const vault = await open();
    const s = {
      folder,
      vault,
      ...ids,
      async sync(...paths: string[]) {
        await s.vault.bridge.rescan(paths);
        await s.vault.bridge.idle();
      },
      async write(path: string, text: string) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), text);
        await s.sync(path);
      },
      async base(change: (text: string) => string) {
        const path = join(folder, "Tasks/Tasks.base");
        const text = readFileSync(path, "utf8");
        const next = change(text);
        expect(next).not.toBe(text);
        writeFileSync(path, next);
        await s.sync("Tasks/Tasks.base");
      },
      async reopen() {
        await s.vault.close();
        s.vault = await open();
      },
    };
    return s;
  }

  async function editThenDelete(s: Setup, path: string): Promise<void> {
    const file = join(s.folder, path);
    const id = s.vault.bridge.idOf(path)!;
    const others = (await s.vault.store.listTree(s.vault.workspaceId))
      .map((d) => d.id)
      .filter((x) => x !== id);

    const edited = `${readFileSync(file, "utf8")}\nadded outside\n`;
    writeFileSync(file, edited);
    await s.sync(path);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect((await s.vault.store.getDoc(id))?.body?.markdown).toBe(readContent(edited).body);

    rmSync(file);
    await s.sync(path);
    await s.sync("");
    expect(existsSync(file)).toBe(false);
    const left = (await s.vault.store.listTree(s.vault.workspaceId)).map((d) => d.id);
    expect(left.sort()).toEqual(others.sort());
  }

  for (const [name, where, prepare] of CASES) {
    test(`${name}: an outside edit is kept, an outside delete stands`, async () => {
      const s = await setup();
      await prepare(s);
      await s.vault.bridge.idle();
      await editThenDelete(s, where ?? "Tasks/Bee.md");
    });

    test(`${name}, reopened: an outside edit is kept, an outside delete stands`, async () => {
      const s = await setup();
      await prepare(s);
      await s.vault.bridge.idle();
      await s.reopen();
      await editThenDelete(s, where ?? "Tasks/Bee.md");
    });
  }

  test("a folder's note deleted outside leaves the folder, without a body", async () => {
    const s = await setup();
    await s.write("Topic/Child.md", "child\n");
    await s.write("Topic.md", "---\nb: 2\na: 1\n---\nabout\n");
    const id = s.vault.bridge.idOf("Topic")!;
    rmSync(join(s.folder, "Topic.md"));
    await s.sync("Topic.md");
    await s.sync("");
    expect(existsSync(join(s.folder, "Topic.md"))).toBe(false);
    expect(s.vault.bridge.pathOf(id)).toBe("Topic/");
    expect((await s.vault.store.getDoc(id))?.body?.markdown ?? "").toBe("");
  });

  test("a whole collection deleted outside stays deleted", async () => {
    const s = await setup();
    rmSync(join(s.folder, "Tasks"), { recursive: true });
    await s.sync("Tasks");
    await s.sync("");
    expect(await titles(s.vault)).toEqual(["N", "Other"]);
    expect(existsSync(join(s.folder, "Tasks"))).toBe(false);
  });
});

describe("external changes (watcher)", () => {
  test("picks up what another program does while the folder is indexed", async () => {
    const folder = fixtureVault({ "Edited.md": "before\n", "Gone.md": "going\n" });
    const files = nodeVaultFiles(folder);
    let changed = false;
    // A sync that failed and a delete the watcher never reported look the same from the tree.
    const errors: unknown[] = [];
    const vault = await openTestVault(folder, {
      onError: (error) => void errors.push(error),
      files: {
        ...files,
        // The index listed the folder and has the old text when the others change.
        async read(path) {
          const data = await files.read(path);
          if (path === "Edited.md" && !changed) {
            changed = true;
            writeFileSync(join(folder, "Edited.md"), "after\n");
            writeFileSync(join(folder, "Late.md"), "late\n");
            rmSync(join(folder, "Gone.md"));
          }
          return data;
        },
      },
      watch: { debounceMs: 30, renameWindowMs: 150 },
    });
    const state = async () => {
      const id = await idOf(vault, "Edited");
      const body = id && (await vault.store.getDoc(id))?.body?.markdown;
      return [...(await titles(vault)), body].join("|");
    };
    const seen = await waitFor(state, (s) => s === "Edited|Late|after\n");
    await vault.bridge.idle();
    expect({ errors: errors.map(String), status: vault.status().error ?? null }).toEqual({
      errors: [],
      status: null,
    });
    expect(seen).toBe("Edited|Late|after\n");
  });

  test("a delete the watcher loses is noticed once the folder is quiet", async () => {
    const folder = fixtureVault({ "Gone.md": "going\n", "Edited.md": "before\n" });
    const files = nodeVaultFiles(folder);
    const vault = await openTestVault(folder, {
      watch: { debounceMs: 5 },
      files: {
        ...files,
        watch: (listener) =>
          files.watch((changes) => {
            const kept = changes.filter((c) => c.type === "rescan" || c.path !== "Gone.md");
            if (kept.length) listener(kept);
          }),
      },
    });
    writeFileSync(join(folder, "Edited.md"), "after\n");
    rmSync(join(folder, "Gone.md"));
    const seen = await waitFor(
      () => titles(vault),
      (t) => t.length === 1,
      30_000,
    );
    expect(seen).toEqual(["Edited"]);
  });

  for (const how of ["is moved away", "is emptied, as a mount point without its disk"] as const) {
    test(`pages and their history stay when the whole folder ${how}`, async () => {
      const folder = fixtureVault({
        "Note.md": "first\n",
        "Folder/Other.md": "other\n",
        "Old.md": "old\n",
      });
      const errors: unknown[] = [];
      const vault = await openTestVault(folder, {
        watch: { debounceMs: 5, renameWindowMs: 20 },
        onError: (error) => errors.push(error),
      });
      const id = (await idOf(vault, "Note"))!;
      const old = (await idOf(vault, "Old"))!;
      await vault.runtime.ops.doc.delete({ id: old });
      await vault.runtime.ops.doc.updateBody({ id, markdown: "second\n" });
      const { versions } = await vault.runtime.ops.doc.listVersions({ id });
      expect(versions.length).toBeGreaterThan(0);

      const away = `${folder}.away`;
      renameSync(folder, away);
      if (how !== "is moved away") mkdirSync(folder);
      await vault.bridge.rescan();
      expect(errors.map(String)).toContain(
        "Error: The folder cannot be reached. Is its disk connected?",
      );
      expect(await titles(vault)).toEqual(["Folder", "  Other", "Note"]);
      await vault.bridge.rescan([".trash/Old.md"]);
      expect((await vault.store.getDoc(old))?.document.deletedAt).toBeString();

      // What is written meanwhile does not make the folder again around it.
      await vault.runtime.ops.doc.updateBody({ id, markdown: "written meanwhile\n" });
      await vault.runtime.ops.doc.create({ workspaceId: vault.workspaceId, title: "Made" });
      const added = await vault.blob.put("0".repeat(64), new Uint8Array(1)).then(
        () => "added",
        () => "refused",
      );
      expect(added).toBe("refused");
      expect(vault.unsaved.get()?.reason).toBe(
        "The folder cannot be reached. Is its disk connected?",
      );
      expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
      await vault.bridge.rescan();
      expect(await titles(vault)).toEqual(["Folder", "  Other", "Note", "Made"]);

      if (how !== "is moved away") rmSync(folder, { recursive: true });
      renameSync(away, folder);
      await vault.bridge.rescan();
      expect((await vault.store.getDoc(id))?.body?.markdown).toBe("written meanwhile\n");
      // The next write brings what waited.
      const other = (await idOf(vault, "Other"))!;
      await vault.runtime.ops.doc.updateBody({ id: other, markdown: "other, too\n" });
      expect(readFileSync(join(folder, "Note.md"), "utf8")).toBe("written meanwhile\n");
      expect(existsSync(join(folder, "Made.md"))).toBe(true);
      expect(vault.unsaved.get()).toBeNull();
      const now = (await vault.runtime.ops.doc.listVersions({ id })).versions;
      expect(now.map((v) => v.id)).toEqual(expect.arrayContaining(versions.map((v) => v.id)));
    });
  }

  test("picks up creates, edits, renames and deletes from another program", async () => {
    const folder = fixtureVault({ "Keep.md": "keep\n", "Note.md": "first\n" });
    const vault = await openTestVault(folder, { watch: { debounceMs: 30, renameWindowMs: 150 } });
    const id = (await idOf(vault, "Note"))!;

    writeFileSync(join(folder, "Note.md"), "second\n");
    await waitFor(
      async () => (await vault.store.getDoc(id))?.body?.markdown,
      (b) => b === "second\n",
    );
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe("second\n");

    mkdirSync(join(folder, "Folder"));
    renameSync(join(folder, "Note.md"), join(folder, "Folder/Moved.md"));
    await waitFor(
      async () => (await vault.store.getDoc(id))?.document.title,
      (t) => t === "Moved",
    );
    expect(vault.bridge.pathOf(id)).toBe("Folder/Moved.md");
    expect((await vault.store.getDoc(id))?.document.title).toBe("Moved");

    writeFileSync(join(folder, "Fresh.md"), "fresh\n");
    await waitFor(
      () => idOf(vault, "Fresh"),
      (x) => x !== undefined,
    );
    expect(await idOf(vault, "Fresh")).toBeDefined();

    rmSync(join(folder, "Keep.md"));
    await waitFor(
      () => idOf(vault, "Keep"),
      (x) => x === undefined,
    );
    expect(await idOf(vault, "Keep")).toBeUndefined();
    await vault.bridge.idle();
  });
});
