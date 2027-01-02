// The bridge on in-memory files (`memory-files.ts`): the main paths of the other suites (index,
// operations → files, external changes with and without the watcher, merges and conflicts,
// databases, the rebuild rule) with no folder on disk. The vault's `folder` names a path that does
// not exist, so anything that reached around the files port would fail or create it.
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { addAttachment, collectBlobs, uuid } from "@lydie/runtime";
import { parse as parseYaml } from "yaml";

import type { VaultFiles } from "./files.ts";
import { sha256 } from "./hash.ts";
import { memoryVaultFiles } from "./memory-files.ts";
import type { MemoryVaultFiles } from "./memory-files.ts";
import { TEMP_MARKER } from "./paths.ts";
import { cleanup, openTestVault, tempDir, waitFor, workspaceOf } from "./test-utils.ts";
import { whyUnsaved } from "./unsaved.ts";
import type { OpenVaultOptions, Vault } from "./vault.ts";

let nowhere = "";

afterEach(async () => {
  await cleanup();
  // Nothing was written where the vault says it is.
  if (nowhere) expect(existsSync(nowhere)).toBe(false);
  nowhere = "";
});

async function openMemoryVault(
  files: MemoryVaultFiles,
  options: Partial<OpenVaultOptions> = {},
): Promise<Vault> {
  nowhere ||= join(tempDir(), "not-on-disk");
  return openTestVault(nowhere, { files, ...options });
}

async function idOf(vault: Vault, title: string): Promise<string | undefined> {
  const tree = await vault.store.listTree(vault.workspaceId, { includeDeleted: true });
  return tree.find((t) => t.title === title)?.id;
}

async function titles(vault: Vault): Promise<string[]> {
  const tree = await vault.store.listTree(vault.workspaceId);
  return tree.map((t) => `${"  ".repeat(t.depth)}${t.title}`);
}

const HOUR = 3_600_000;

const text = async (files: MemoryVaultFiles, path: string) => files.readText(path);

describe("index", () => {
  test("maps files and folders to documents, frontmatter to properties, links to targets", async () => {
    const files = memoryVaultFiles({
      "Home.md": "# Home\n\nSee [[Idea#Why|why]] and [md](Projects/Plan.md).\n",
      "Projects/Plan.md": "---\nstatus: active\nnested: {a: 1}\n---\nThe plan\n",
      "Projects/Idea.md": "An idea\n\n## Why\n",
      "Empty folder/": "",
      ".obsidian/app.json": "{}",
      "node_modules/x/README.md": "nope",
      "attachments/notes.md": "not a document",
      [`.Home.md${TEMP_MARKER}1234`]: "left by a crash",
    });
    const vault = await openMemoryVault(files);
    const ws = await workspaceOf(vault);
    expect(ws.map((d) => `${"  ".repeat(d.depth)}${d.title}`)).toEqual([
      "Empty folder",
      "Home",
      "Projects",
      "  Idea",
      "  Plan",
    ]);
    const plan = ws.find((d) => d.title === "Plan")!;
    const idea = ws.find((d) => d.title === "Idea")!;
    expect(plan.properties).toEqual({ status: "active" });
    expect(plan.body).toBe("The plan\n");
    expect(ws.find((d) => d.title === "Home")!.links).toEqual(
      [
        `link|markdown|Projects/Plan.md|${plan.id}|||`,
        `link|wikilink|Idea|${idea.id}|Why||`,
      ].sort(),
    );
    // Leftovers of interrupted writes are removed on open; workspace.json is written.
    expect(
      Object.keys(files.snapshot({ lydie: true })).filter((p) => p.includes(TEMP_MARKER)),
    ).toEqual([]);
    expect(JSON.parse((await text(files, ".lydie/workspace.json"))!).workspaceId).toBe(
      vault.workspaceId,
    );
  });

  test("reopening reads only what changed; a rename while closed keeps the id", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n", "B.md": "b\n", "Old.md": "old\n" });
    const databasePath = join(tempDir(), "db.sqlite");
    let vault = await openMemoryVault(files, { databasePath });
    expect(vault.index.read).toBe(3);
    const id = await idOf(vault, "Old");
    await vault.close();

    vault = await openMemoryVault(files, { databasePath });
    expect(vault.index).toMatchObject({ read: 0, created: 0, updated: 0, removed: 0 });
    await vault.close();

    await files.write("B.md", "b changed\n");
    await files.move("Old.md", "Moved.md");
    vault = await openMemoryVault(files, { databasePath });
    expect(vault.index).toMatchObject({ read: 2, moved: 1 });
    expect(await idOf(vault, "Moved")).toBe(id);
    expect((await vault.store.getDoc((await idOf(vault, "B"))!))!.body!.markdown).toBe(
      "b changed\n",
    );
  });

  test("deleting the database and reopening gives the same workspace and writes nothing", async () => {
    const files = memoryVaultFiles({
      "Inbox.md": "Links: [[Alpha]], [[Projects/Beta]]\n",
      "Alpha.md": "---\ntags: [x]\n---\nalpha\n",
      "Projects/Beta.md": "beta\n",
      "Archive/Old.md": "old\n",
    });
    const vault = await openMemoryVault(files);
    const ops = vault.runtime.ops;
    await ops.doc.rename({ id: (await idOf(vault, "Alpha"))!, title: "Alpha prime" });
    const created = await ops.doc.create({
      workspaceId: vault.workspaceId,
      parentId: (await idOf(vault, "Projects"))!,
      title: "New",
      markdown: "[[Inbox]]\n",
    });
    await ops.doc.create({ workspaceId: vault.workspaceId, parentId: created.id, title: "Child" });
    await ops.doc.delete({ id: (await idOf(vault, "Old"))! });
    const before = await workspaceOf(vault);
    const disk = files.snapshot({ lydie: true });
    await vault.close();
    rmSync(vault.databasePath);

    const rebuilt = await openMemoryVault(files);
    expect(rebuilt.workspaceId).toBe(vault.workspaceId);
    expect(await workspaceOf(rebuilt)).toEqual(before);
    expect(files.snapshot({ lydie: true })).toEqual(disk);
  });
});

describe("operations → files", () => {
  test("create, body, properties and a folder note", async () => {
    const files = memoryVaultFiles({ "Untitled.md": "x\n", "Parent.md": "p\n" });
    const vault = await openMemoryVault(files);
    const ops = vault.runtime.ops;
    const doc = await ops.doc.create({
      workspaceId: vault.workspaceId,
      title: "New note",
      properties: { status: "draft" },
      markdown: "Body\n",
    });
    expect(await text(files, "New note.md")).toBe(`---\nid: ${doc.id}\nstatus: draft\n---\nBody\n`);
    const untitled = await ops.doc.create({ workspaceId: vault.workspaceId });
    expect(vault.bridge.pathOf(untitled.id)).toBe("Untitled 1.md");
    await ops.doc.create({
      workspaceId: vault.workspaceId,
      parentId: (await idOf(vault, "Parent"))!,
      title: "Kid",
    });
    expect(await files.stat("Parent/Kid.md")).toMatchObject({ kind: "file" });

    await ops.doc.updateBody({ id: doc.id, edits: [{ oldStr: "Body", newStr: "Edited" }] });
    await ops.doc.setProperties({ id: doc.id, set: { status: "done" } });
    expect(await text(files, "New note.md")).toBe(
      `---\nid: ${doc.id}\nstatus: done\n---\nEdited\n`,
    );

    // Nothing is written when nothing changed.
    const before = (await files.stat("New note.md"))!.mtime;
    await ops.doc.updateBody({ id: doc.id, markdown: "Edited\n" });
    expect((await files.stat("New note.md"))!.mtime).toBe(before);
  });

  test("rename and move rewrite links in other files", async () => {
    const files = memoryVaultFiles({
      "Target.md": "t\n",
      "Links.md": "* [[Target]] and ![[Target]]\n* [md](Target.md) and [rel](./A/Note.md)\n",
      "A/Note.md": "[up](../B/Other.md)\n",
      "A/Note/Child.md": "child\n",
      "B/Other.md": "o\n",
      "C/.keep": "",
    });
    const vault = await openMemoryVault(files);
    const ops = vault.runtime.ops;
    await ops.doc.rename({ id: (await idOf(vault, "Target"))!, title: "New target" });
    const note = (await idOf(vault, "Note"))!;
    await ops.doc.move({ id: note, parentId: (await idOf(vault, "C"))! });
    expect(files.snapshot()).toEqual({
      "B/Other.md": "o\n",
      "C/.keep": "",
      "C/Note.md": "[up](../B/Other.md)\n",
      "C/Note/Child.md": "child\n",
      "Links.md":
        "* [[New target]] and ![[New target]]\n* [md](New%20target.md) and [rel](./C/Note.md)\n",
      "New target.md": "t\n",
    });
    expect(vault.bridge.pathOf((await idOf(vault, "Child"))!)).toBe("C/Note/Child.md");
    // A folder without a note is a document of its own: it stays.
    expect(await files.stat("A")).toMatchObject({ kind: "dir" });
  });

  test("a folder's rename opens only the files whose links say something else", async () => {
    const memory = memoryVaultFiles({
      "Area/One.md": "To [[Two]].\n",
      "Area/Two.md": "To [[One]] and [up](../Out.md).\n",
      "By name.md": "See [[One]] and [[Two|2]].\n",
      "By path.md": "See [[Area/One]] and [two](Area/Two.md).\n",
      "Folder.md": "See [[Area]].\n",
      "Out.md": "out\n",
    });
    const read: string[] = [];
    const files = {
      ...memory,
      read: (path: string) => {
        if (!path.startsWith(".")) read.push(path);
        return memory.read(path);
      },
    };
    const vault = await openTestVault(join(tempDir(), "not-on-disk"), { files });
    const id = (await idOf(vault, "Area"))!;
    read.length = 0;
    await vault.runtime.ops.doc.rename({ id, title: "Zone" });
    expect([...new Set(read)].sort()).toEqual(["By path.md", "Folder.md"]);
    expect(await text(memory, "By path.md")).toBe("See [[Zone/One]] and [two](Zone/Two.md).\n");
    expect(await text(memory, "Folder.md")).toBe("See [[Zone]].\n");
    expect(await text(memory, "Zone/Two.md")).toBe("To [[One]] and [up](../Out.md).\n");
    const one = (await idOf(vault, "One"))!;
    const from = async () => (await vault.store.backlinks(one)).map((b) => b.source.title).sort();
    expect(await from()).toEqual(["By name", "By path", "Two"]);
  });

  test("delete moves to .trash, restore moves back, purge deletes", async () => {
    const files = memoryVaultFiles({ "Keep.md": "k\n", "Gone.md": "g\n", "Gone/Kid.md": "kid\n" });
    const vault = await openMemoryVault(files);
    const id = (await idOf(vault, "Gone"))!;
    await vault.runtime.ops.doc.delete({ id });
    expect(files.snapshot()).toEqual({
      ".trash/Gone.md": "g\n",
      ".trash/Gone/Kid.md": "kid\n",
      "Keep.md": "k\n",
    });
    expect(JSON.parse((await text(files, ".lydie/trash.json"))!)[id]).toMatchObject({
      key: ".trash/Gone",
      title: "Gone",
    });
    await vault.runtime.ops.doc.restore({ id });
    expect(files.snapshot()).toEqual({
      "Gone.md": "g\n",
      "Gone/Kid.md": "kid\n",
      "Keep.md": "k\n",
    });
    await vault.runtime.ops.doc.delete({ id });
    await vault.runtime.ops.doc.purge({ id });
    expect(files.snapshot()).toEqual({ "Keep.md": "k\n" });
  });

  test("attachments land in the attachments folder once per content", async () => {
    const files = memoryVaultFiles({ "Note.md": "n\n" });
    const vault = await openMemoryVault(files);
    const data = new TextEncoder().encode("PNGDATA");
    const add = (filename: string) =>
      addAttachment(vault.runtime, vault.blob, {
        workspaceId: vault.workspaceId,
        filename,
        contentType: "image/png",
        data,
      });
    const a = await add("photo.png");
    const b = await add("copy.png");
    expect(files.snapshot()).toEqual({ "Note.md": "n\n", "attachments/photo.png": "PNGDATA" });
    expect(await vault.blob.get(a.sha256)).toEqual(data);
    for (const id of [a.id, b.id]) {
      await vault.runtime.ops.attachment.delete({ id });
      await vault.runtime.ops.attachment.purge({ id });
    }
    // Released, not deleted yet: the collector deletes them after a grace period.
    expect(files.snapshot()).toEqual({ "Note.md": "n\n", "attachments/photo.png": "PNGDATA" });
    const gc = { db: vault.store.ports.db, blob: vault.blob };
    expect((await collectBlobs(gc)).deleted).toEqual([]);
    expect((await collectBlobs(gc, { now: Date.now() + HOUR })).deleted).toEqual([a.sha256]);
    expect(files.snapshot()).toEqual({ "Note.md": "n\n" });
  });

  test("released bytes added again are taken back; orphaned staged bytes are collected", async () => {
    const files = memoryVaultFiles({ "Note.md": "n\n" });
    const vault = await openMemoryVault(files);
    const input = {
      workspaceId: vault.workspaceId,
      filename: "photo.png",
      contentType: "image/png",
      data: new TextEncoder().encode("PNGDATA"),
    };
    const a = await addAttachment(vault.runtime, vault.blob, input);
    await vault.runtime.ops.attachment.delete({ id: a.id });
    await vault.runtime.ops.attachment.purge({ id: a.id });
    const b = await addAttachment(vault.runtime, vault.blob, { ...input, filename: "again.png" });
    await vault.bridge.idle();
    expect(files.snapshot()).toEqual({ "Note.md": "n\n", "attachments/photo.png": "PNGDATA" });
    const gc = { db: vault.store.ports.db, blob: vault.blob };
    expect((await collectBlobs(gc, { now: Date.now() + HOUR })).deleted).toEqual([]);
    expect(await vault.blob.get(b.sha256)).toEqual(input.data);

    const key = "f".repeat(64);
    await vault.blob.put(key, new TextEncoder().encode("orphan"));
    expect(await files.stat(`.lydie/staging/${key}`)).toMatchObject({ kind: "file" });
    expect(await vault.blob.list!()).toEqual([{ key, modifiedAt: expect.any(Number) }]);
    expect((await collectBlobs(gc, { now: Date.now() + HOUR })).deleted).toEqual([key]);
    expect(await files.stat(`.lydie/staging/${key}`)).toBeNull();
  });

  test("attachment paths from the folder's metadata stay inside it", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const secret = "secret\n";
    const record = (path: string) => ({
      path,
      workspaceId: "01900000-0000-7000-8000-000000000001",
      documentId: null,
      filename: "x",
      contentType: "application/octet-stream",
      size: secret.length,
      sha256: sha256(secret),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
      createdBy: null,
      updatedBy: null,
    });
    const files = memoryVaultFiles({
      "Note.md": "n\n",
      ".lydie/workspace.json": JSON.stringify({
        version: 1,
        workspaceId: "01900000-0000-7000-8000-000000000001",
        attachmentsFolder: "../outside",
      }),
      ".lydie/attachments.json": JSON.stringify({
        "01900000-0000-7000-8000-0000000000a1": record("attachments/../../outside/x"),
        "01900000-0000-7000-8000-0000000000a2": record(".git/config"),
      }),
    });
    const vault = await openMemoryVault(files);
    expect(await vault.blob.get(sha256(secret))).toBeNull();
    expect(warn.mock.calls.filter(([m]) => String(m).includes("attachments.json"))).toHaveLength(2);
    // An attachments folder outside the vault falls back to the default.
    await addAttachment(vault.runtime, vault.blob, {
      workspaceId: vault.workspaceId,
      filename: "photo.png",
      contentType: "image/png",
      data: new TextEncoder().encode("PNGDATA"),
    });
    expect(await text(files, "attachments/photo.png")).toBe("PNGDATA");
    warn.mockRestore();
  });
});

describe("external changes", () => {
  test("create, modify, delete, rename and folder moves (rescan)", async () => {
    const files = memoryVaultFiles({
      "A.md": "a\n",
      "B.md": "b\n",
      "Old.md": "body\n",
      "Ref.md": "[[Old]]\n",
      "Projects/One.md": "1\n",
      "Archive/x.md": "x\n",
    });
    const vault = await openMemoryVault(files);
    const old = await idOf(vault, "Old");
    const one = await idOf(vault, "One");
    await files.write("C.md", "---\nk: v\n---\nnew [[A]]\n");
    await files.write("A.md", "a changed\n");
    await files.remove("B.md");
    await files.move("Old.md", "New.md");
    await files.move("Projects", "Archive/Old projects");
    await vault.bridge.rescan([
      "C.md",
      "A.md",
      "B.md",
      "Old.md",
      "New.md",
      "Projects",
      "Archive/Old projects",
    ]);
    expect(await titles(vault)).toEqual([
      "A",
      "Archive",
      "  Old projects",
      "    One",
      "  x",
      "C",
      "New",
      "Ref",
    ]);
    expect(await idOf(vault, "New")).toBe(old);
    expect(await idOf(vault, "One")).toBe(one);
    expect((await vault.store.backlinks(old!)).map((b) => b.targetRef)).toEqual(["Old"]);
    const c = await vault.store.getDoc((await idOf(vault, "C"))!);
    expect(c?.document.properties).toEqual({ k: "v" });
    expect((await vault.store.getDoc((await idOf(vault, "A"))!))?.body?.markdown).toBe(
      "a changed\n",
    );
    expect(vault.runtime.history.canUndo()).toBe(false);
  });

  test("the watcher reports another program's changes, and not the bridge's own", async () => {
    const files = memoryVaultFiles({ "Keep.md": "keep\n", "Note.md": "first\n" });
    const vault = await openMemoryVault(files, { watch: { debounceMs: 20, renameWindowMs: 100 } });
    expect(files.watching).toBe(true);
    const changes: string[][] = [];
    vault.bridge.onExternalChange((c) => changes.push(c.ids));
    const id = (await idOf(vault, "Note"))!;
    const keep = (await idOf(vault, "Keep"))!;

    await vault.runtime.ops.doc.updateBody({ id: keep, markdown: "kept\n" });
    await vault.bridge.idle();
    expect(changes).toEqual([]);

    await files.write("Note.md", "second\n");
    await waitFor(
      async () => (await vault.store.getDoc(id))?.body?.markdown,
      (b) => b === "second\n",
    );
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe("second\n");

    await files.move("Note.md", "Folder/Moved.md");
    await waitFor(
      async () => (await vault.store.getDoc(id))?.document.title,
      (t) => t === "Moved",
    );
    expect(vault.bridge.pathOf(id)).toBe("Folder/Moved.md");

    await files.remove("Keep.md");
    await waitFor(
      () => idOf(vault, "Keep").then(async (x) => x && (await vault.store.getDoc(x))),
      (x) => !x,
    );
    expect(await titles(vault)).toEqual(["Folder", "  Moved"]);
    await vault.bridge.idle();
    await vault.close();
    expect(files.watching).toBe(false);
  });

  // The folder with another program's `change` made while it is indexed: after the index listed the
  // folder and read `path` (it has the old text), before it reads on.
  function changedWhileIndexing(
    files: MemoryVaultFiles,
    path: string,
    change: () => Promise<void>,
  ): VaultFiles {
    let changed = false;
    return {
      ...files,
      async read(read) {
        const data = await files.read(read);
        if (read === path && !changed) {
          changed = true;
          await change();
        }
        return data;
      },
    };
  }

  test("changes made while the folder is indexed are not missed", async () => {
    const files = memoryVaultFiles({
      "Gone.md": "going\n",
      "Edited.md": "before\n",
      "Moved.md": "moves along\n",
      "Links.md": "[[Late]] and [[Moved]]\n",
      "Tasks/Tasks.base": "views:\n  - type: table\n    name: Table\n",
      "Tasks/One.md": "one\n",
    });
    let changes = 0;
    const during = changedWhileIndexing(files, "Edited.md", async () => {
      changes++;
      await files.write("Late.md", "written meanwhile\n");
      await files.write("Edited.md", "after\n");
      await files.remove("Gone.md");
      await files.move("Moved.md", "Tasks/Moved.md");
    });
    nowhere = join(tempDir(), "not-on-disk");
    const vault = await openTestVault(nowhere, {
      files: during,
      watch: { debounceMs: 5, renameWindowMs: 20 },
    });
    await vault.bridge.idle();
    expect(changes).toBe(1);
    expect(vault.status()).toMatchObject({ state: "ready", watching: true, error: null });
    expect(await titles(vault)).toEqual(["Edited", "Late", "Links", "Tasks", "  Moved", "  One"]);
    const body = async (title: string) =>
      (await vault.store.getDoc((await idOf(vault, title))!))?.body?.markdown;
    expect(await body("Edited")).toBe("after\n");
    expect(await body("Late")).toBe("written meanwhile\n");

    // What a full comparison with the folder finds: nothing left to do, and the same ids.
    const before = await workspaceOf(vault);
    const reported: string[][] = [];
    vault.bridge.onExternalChange((c) => reported.push(c.ids));
    await vault.bridge.rescan(["Edited.md", "Late.md", "Gone.md", "Moved.md", "Tasks/Moved.md"]);
    expect(reported).toEqual([]);
    expect(await workspaceOf(vault)).toEqual(before);
  });

  test("what the index itself writes changes nothing when it is reported", async () => {
    // Two notes claiming one id: the second gets another, recorded in `.lydie/ids.json`.
    const id = "01a20519-62f0-70b6-9fd3-549920864b73";
    const files = memoryVaultFiles({
      "A.md": `---\nid: ${id}\n---\na\n`,
      "B.md": `---\nid: ${id}\n---\nb\n`,
      "Tasks/Tasks.base": "views:\n  - type: table\n    name: Table\n",
      [`.A.md${TEMP_MARKER}1234`]: "left by a crash",
    });
    const vault = await openMemoryVault(files, { watch: { debounceMs: 5, renameWindowMs: 20 } });
    const before = await workspaceOf(vault);
    const onDisk = files.snapshot({ lydie: true });
    await vault.bridge.idle();
    expect(await workspaceOf(vault)).toEqual(before);
    expect(files.snapshot({ lydie: true })).toEqual(onDisk);
    expect(before.map((d) => d.title)).toEqual(["A", "B", "Tasks"]);
  });

  test("closing while the watcher starts or the index runs leaves nothing watching", async () => {
    for (const when of ["watch", "read"] as const) {
      const files = memoryVaultFiles({ "A.md": "a\n" });
      const gate = Promise.withResolvers<void>();
      const reached = Promise.withResolvers<void>();
      const hold = async () => {
        reached.resolve();
        await gate.promise;
      };
      nowhere = join(tempDir(), "not-on-disk");
      const vault = await openTestVault(nowhere, {
        files: {
          ...files,
          watch: async (listener) => {
            if (when === "watch") await hold();
            return files.watch(listener);
          },
          read: async (path) => {
            if (when === "read" && path === "A.md") await hold();
            return files.read(path);
          },
        },
        watch: true,
        indexInBackground: true,
      });
      await reached.promise;
      const closed = vault.bridge.close();
      gate.resolve();
      await closed;
      await vault.indexed;
      expect(files.watching).toBe(false);
      expect(vault.status()).toMatchObject({ state: "closed", watching: false });
      await vault.close();
    }
  });

  test("a background index waits for indexAfter, and holds the queue meanwhile", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n" });
    nowhere = join(tempDir(), "not-on-disk");
    const start = Promise.withResolvers<void>();
    const vault = await openTestVault(nowhere, {
      files,
      watch: false,
      indexInBackground: true,
      indexAfter: start.promise,
    });
    let rescanned = false;
    const rescan = vault.bridge.rescan().then(() => (rescanned = true));
    await sleep(20);
    expect(await titles(vault)).toEqual([]);
    expect(rescanned).toBe(false);
    start.resolve();
    await vault.indexed;
    await rescan;
    expect(await titles(vault)).toEqual(["A"]);
  });

  test("a failed index stops watching and applies nothing that was reported", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n" });
    nowhere = join(tempDir(), "not-on-disk");
    const errors: unknown[] = [];
    const vault = await openTestVault(nowhere, {
      files: {
        ...files,
        read: async (path) => {
          if (path !== "A.md") return files.read(path);
          await files.write("B.md", "b\n");
          // Longer than the debounce: the batch is waiting for the queue when the index fails.
          await sleep(40);
          throw new Error("disk gone");
        },
      },
      watch: { debounceMs: 5 },
      indexInBackground: true,
      onError: (error) => errors.push(error),
    });
    const failure = await vault.indexed.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(failure)).toContain("disk gone");
    await vault.bridge.idle();
    expect(files.watching).toBe(false);
    expect(vault.status()).toMatchObject({ state: "error", watching: false });
    expect(await titles(vault)).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  test("after a failed index, a rescan creates nothing from half of the folder", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n", "B.md": "b\n" });
    nowhere = join(tempDir(), "not-on-disk");
    const vault = await openTestVault(nowhere, {
      files: {
        ...files,
        read: async (path) => {
          if (path === "B.md") throw new Error("disk gone");
          return files.read(path);
        },
      },
      indexInBackground: true,
      onError: () => {},
    });
    await vault.indexed.catch(() => {});
    await vault.bridge.rescan();
    expect(await titles(vault)).toEqual([]);
  });

  test("a close while a failing index runs ends closed", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n" });
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    nowhere = join(tempDir(), "not-on-disk");
    const vault = await openTestVault(nowhere, {
      files: {
        ...files,
        read: async (path) => {
          if (path !== "A.md") return files.read(path);
          reached.resolve();
          await gate.promise;
          throw new Error("disk gone");
        },
      },
      indexInBackground: true,
      onError: () => {},
    });
    await reached.promise;
    const closed = vault.bridge.close();
    gate.resolve();
    await closed;
    await vault.indexed.catch(() => {});
    expect(vault.status().state).toBe("closed");
    await vault.close();
  });

  test("a folder that cannot be watched is indexed, then opening fails", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n" });
    nowhere = join(tempDir(), "not-on-disk");
    const vault = await openTestVault(nowhere, {
      files: { ...files, watch: () => Promise.reject(new Error("no watches left")) },
      watch: true,
      indexInBackground: true,
    });
    const failure = await vault.indexed.then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(failure)).toContain("no watches left");
    expect(vault.status()).toMatchObject({
      state: "ready",
      watching: false,
      error: "no watches left",
    });
    expect(await titles(vault)).toEqual(["A"]);
  });

  // A scan lists one folder after another. `during` runs once, right before `dir` is listed.
  function whileListing(files: MemoryVaultFiles) {
    const next = { dir: "", during: null as (() => Promise<unknown>) | null, lists: 0 };
    const port: VaultFiles = {
      ...files,
      async list(dir) {
        if (dir === "") next.lists++;
        const { during } = next;
        if (during && dir === next.dir) {
          next.during = null;
          await during();
        }
        return files.list(dir);
      },
    };
    return { port, next };
  }

  for (const [seen, from, to] of [
    ["in neither place", "Folder/Note.md", "Moved.md"],
    ["in both places", "Note.md", "Folder/Moved.md"],
  ] as const) {
    for (const how of ["a rescan", "opening"] as const) {
      test(`a note moved during ${how}, which finds it ${seen}, stays the same document`, async () => {
        const files = memoryVaultFiles({
          [from]: "body\n",
          "Folder/Stays.md": "stays\n",
          "Ref.md": "[[Note]]\n",
        });
        const { port, next } = whileListing(files);
        const folder = join(tempDir(), "not-on-disk");
        const options = { files: port, databasePath: join(tempDir("lydie-db-"), "w.sqlite") };
        let vault = await openTestVault(folder, options);
        const id = (await idOf(vault, "Note"))!;
        await vault.runtime.ops.doc.updateBody({ id, markdown: "edited\n" });
        const versions = (await vault.runtime.ops.doc.listVersions({ id })).versions;
        expect(versions).toHaveLength(2);
        const events: string[] = [];

        next.dir = "Folder";
        next.during = () => files.move(from, to);
        if (how === "opening") {
          await vault.close();
          vault = await openTestVault(folder, options);
        } else {
          vault.subscribe((es) => events.push(...es.map((e) => e.type)));
          await vault.bridge.rescan();
        }
        // What the watcher reports of the move afterwards.
        await vault.bridge.rescan([from, to]);

        expect(next.during).toBeNull();
        expect(vault.bridge.pathOf(id)).toBe(to);
        expect(events.filter((e) => /deleted|purged|created/.test(e))).toEqual([]);
        expect((await vault.runtime.ops.doc.listVersions({ id })).versions).toEqual(versions);
        expect((await vault.store.backlinks(id)).map((b) => b.source.title)).toEqual(["Ref"]);
        expect(await titles(vault)).toHaveLength(4);
      });
    }
  }

  for (const how of ["a rescan", "opening"] as const) {
    test(`a note that moves again during every scan of ${how} stays the same document`, async () => {
      const files = memoryVaultFiles({
        "A/Stays.md": "a\n",
        "C/Note.md": "body\n",
        "C/Stays.md": "c\n",
      });
      let scans = Infinity;
      // Each scan lists A first: the note is there only once A is listed, and in C only before.
      const port: VaultFiles = {
        ...files,
        async list(dir) {
          if (scans < 2 && dir === "" && ++scans === 2) await files.move("A/Moved.md", "C/Note.md");
          if (scans <= 2 && dir === "C") await files.move("C/Note.md", "A/Moved.md");
          return files.list(dir);
        },
      };
      const folder = join(tempDir(), "not-on-disk");
      const options = { files: port, databasePath: join(tempDir("lydie-db-"), "w.sqlite") };
      let vault = await openTestVault(folder, options);
      const id = (await idOf(vault, "Note"))!;
      await vault.runtime.ops.doc.updateBody({ id, markdown: "edited\n" });
      const versions = (await vault.runtime.ops.doc.listVersions({ id })).versions;
      expect(versions).toHaveLength(2);

      if (how === "opening") await vault.close();
      scans = 0;
      if (how === "opening") vault = await openTestVault(folder, options);
      else await vault.bridge.rescan();
      scans = Infinity;
      await vault.bridge.rescan();

      expect(vault.bridge.pathOf(id)).toBe("A/Moved.md");
      expect((await vault.runtime.ops.doc.listVersions({ id })).versions).toEqual(versions);
      expect(await titles(vault)).toEqual(["A", "  Moved", "  Stays", "C", "  Stays"]);
    });
  }

  // Memory files have no identity, as in a browser's folder or after a save by write-and-rename.
  describe("a note changed and moved before it is seen", () => {
    const LONG = "# Plan\n\nBook the train.\nPack the tent.\nCall Ada.\n";
    const CHANGED = LONG.replace("Call Ada.", "Call Ada on Monday.");

    async function changeAndMove(
      before: Record<string, string>,
      change: (files: MemoryVaultFiles) => Promise<void>,
      how: "a rescan" | "opening",
      title: string,
      reported = [""],
    ) {
      const files = memoryVaultFiles(before);
      const folder = join(tempDir(), "not-on-disk");
      const options = { files, databasePath: join(tempDir("lydie-db-"), "w.sqlite") };
      let vault = await openTestVault(folder, options);
      const id = (await idOf(vault, title))!;
      if (how === "opening") await vault.close();
      await change(files);
      if (how === "opening") vault = await openTestVault(folder, options);
      else for (const path of reported) await vault.bridge.rescan([path]);
      return { vault, id };
    }

    for (const how of ["a rescan", "opening"] as const) {
      test(`stays the same page under its own name (${how})`, async () => {
        const { vault, id } = await changeAndMove(
          { "Trip.md": LONG, "Ref.md": "[[Trip]]\n", "Folder/Other.md": "other\n" },
          async (files) => {
            await files.remove("Trip.md");
            await files.write("Folder/Trip.md", CHANGED);
          },
          how,
          "Trip",
          ["Folder/Trip.md", "Trip.md"],
        );
        expect(vault.bridge.pathOf(id)).toBe("Folder/Trip.md");
        const row = await vault.store.getDoc(id);
        expect(row?.body?.markdown).toBe(CHANGED);
        expect((await vault.store.backlinks(id)).map((b) => b.source.title)).toEqual(["Ref"]);
      });

      test(`stays the same page under a new name (${how})`, async () => {
        const { vault, id } = await changeAndMove(
          { "Trip.md": LONG, "Ref.md": "ref\n" },
          async (files) => {
            await files.remove("Trip.md");
            await files.write("Journey.md", CHANGED);
          },
          how,
          "Trip",
        );
        expect(vault.bridge.pathOf(id)).toBe("Journey.md");
      });
    }

    test("a new note that only shares a template with the deleted one is a new page", async () => {
      const day = (text: string) => `# Tasks\n\n## Notes\n\n${text}\n`;
      const { vault, id } = await changeAndMove(
        { "Monday.md": day("Wrote to Ada.\nRan.") },
        async (files) => {
          await files.remove("Monday.md");
          await files.write("Tuesday.md", day("Slept.\nRead a book."));
        },
        "a rescan",
        "Monday",
      );
      expect(vault.bridge.pathOf(id)).toBeNull();
      expect(await titles(vault)).toEqual(["Tuesday"]);
    });

    test("two files that could both be it are both new pages", async () => {
      const { vault, id } = await changeAndMove(
        { "Trip.md": LONG },
        async (files) => {
          await files.remove("Trip.md");
          await files.write("A.md", CHANGED);
          await files.write("B.md", CHANGED);
        },
        "a rescan",
        "Trip",
      );
      expect(vault.bridge.pathOf(id)).toBeNull();
      expect(await titles(vault)).toEqual(["A", "B"]);
    });
  });

  test("a deleted file takes one scan of the folder, and leaves at once", async () => {
    const files = memoryVaultFiles({ "Note.md": "body\n", "Other.md": "other\n" });
    const { port, next } = whileListing(files);
    const vault = await openTestVault(join(tempDir(), "not-on-disk"), { files: port });
    next.lists = 0;
    await files.write("Other.md", "edited\n");
    await files.write("New.md", "new\n");
    await vault.bridge.rescan(["Other.md", "New.md"]);
    expect(next.lists).toBe(0);
    await files.remove("Note.md");
    await vault.bridge.rescan(["Note.md"]);
    expect(await titles(vault)).toEqual(["New", "Other"]);
    expect(next.lists).toBe(1);
  });

  test("a restored note does not take the place of a file nobody reported yet", async () => {
    const files = memoryVaultFiles({ "Note.md": "mine\n" });
    const vault = await openMemoryVault(files);
    const id = (await idOf(vault, "Note"))!;
    await vault.runtime.ops.doc.delete({ id });
    await files.write("Note.md", "another\n");
    await vault.runtime.ops.doc.restore({ id });
    expect(files.snapshot()).toEqual({ "Note.md": "another\n", "Note 1.md": "mine\n" });
  });

  test("a conflict copy does not take the place of a file nobody reported yet", async () => {
    const files = memoryVaultFiles({ "Note.md": "old\n" });
    const vault = await openMemoryVault(files);
    const id = (await idOf(vault, "Note"))!;
    await files.write("Note.md", "theirs\n");
    setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
    try {
      await files.write("Note.conflict-20261201T100000Z.md", "unseen\n");
      await vault.runtime.ops.doc.updateBody({ id, markdown: "ours\n" });
    } finally {
      setSystemTime();
    }
    expect(files.snapshot()).toEqual({
      "Note.md": "theirs\n",
      "Note.conflict-20261201T100000Z.md": "unseen\n",
      "Note.conflict-20261201T100000Z 1.md": "ours\n",
    });
  });

  test("an edit by another program that could not be stored is not written over", async () => {
    const files = memoryVaultFiles({ "Note.md": "Top.\n\nBottom.\n" });
    const errors: unknown[] = [];
    const vault = await openMemoryVault(files, { onError: (error) => errors.push(error) });
    const id = (await idOf(vault, "Note"))!;
    await files.write("Note.md", "Top, theirs.\n\nBottom.\n");
    const spy = spyOn(vault.runtime, "transaction").mockRejectedValue(new Error("database busy"));
    await vault.bridge.rescan(["Note.md"]);
    spy.mockRestore();
    expect(errors.map(String)).toEqual(["Error: database busy"]);
    await vault.runtime.ops.doc.updateBody({ id, markdown: "Top.\n\nBottom, ours.\n" });
    expect(files.snapshot()).toEqual({ "Note.md": "Top, theirs.\n\nBottom, ours.\n" });
  });

  // `during` runs once, right before the file is read for the `nth` time from now.
  function beforeRead(files: MemoryVaultFiles) {
    const next = { path: "", nth: 0, during: null as (() => Promise<unknown>) | null };
    const port: VaultFiles = {
      ...files,
      async read(path) {
        if (path === next.path && next.nth > 0 && --next.nth === 0) await next.during?.();
        return files.read(path);
      },
    };
    return { port, next };
  }

  test("a note deleted while an edit of it by another program is applied stays deleted", async () => {
    const files = memoryVaultFiles({ "Note.md": "---\na: 1\n---\nbody\n", "Other.md": "other\n" });
    const { port, next } = beforeRead(files);
    const vault = await openTestVault(join(tempDir(), "not-on-disk"), { files: port });
    await files.write("Note.md", "---\na: 2\n---\nbody\n");
    // Read once to apply the edit, then again to see whether the file needs writing.
    Object.assign(next, { path: "Note.md", nth: 2, during: () => files.remove("Note.md") });
    await vault.bridge.rescan(["Note.md"]);
    expect(next.nth).toBe(0);
    expect(Object.keys(files.snapshot())).toEqual(["Other.md"]);
    await vault.bridge.rescan(["Note.md"]);
    expect(await titles(vault)).toEqual(["Other"]);
  });

  test("a note deleted while the links in it are written again stays deleted", async () => {
    const files = memoryVaultFiles({ "Target.md": "target\n", "Ref.md": "[[Target]]\n" });
    let deleted = false;
    const vault = await openTestVault(join(tempDir(), "not-on-disk"), {
      files: {
        ...files,
        async replace(path, data) {
          if (path === "Ref.md" && !deleted) {
            deleted = true;
            await files.remove(path);
          }
          return files.replace(path, data);
        },
      },
    });
    await vault.runtime.ops.doc.rename({ id: (await idOf(vault, "Target"))!, title: "Renamed" });
    expect(deleted).toBe(true);
    expect(Object.keys(files.snapshot())).toEqual(["Renamed.md"]);
    await vault.bridge.rescan(["Ref.md"]);
    expect(await titles(vault)).toEqual(["Renamed"]);
  });

  test("a row moved by another program while its relation is written again is not doubled", async () => {
    const files = memoryVaultFiles();
    const { port, next } = beforeRead(files);
    const vault = await openTestVault(join(tempDir(), "not-on-disk"), { files: port });
    const { ops } = vault.runtime;
    const ws = vault.workspaceId;
    const books = (await ops.database.create({ workspaceId: ws, title: "Books" })).database.id;
    const dune = await ops.database.createRow({ databaseId: books, title: "Dune" });
    const tasks = (await ops.database.create({ workspaceId: ws, title: "Tasks" })).database.id;
    const book = await ops.database.addProperty({
      databaseId: tasks,
      name: "Book",
      type: "relation",
      config: { relation: { databaseId: books } },
    });
    const row = await ops.database.createRow({
      databaseId: tasks,
      title: "Read",
      values: { [book.id]: [dune.id] },
    });
    Object.assign(next, {
      path: "Tasks/Read.md",
      nth: 1,
      during: () => files.move("Tasks/Read.md", "Tasks/Moved.md"),
    });
    await ops.doc.rename({ id: dune.id, title: "Dune II" });
    expect(next.nth).toBe(0);
    await vault.bridge.rescan(["Tasks/Read.md", "Tasks/Moved.md"]);
    expect(vault.bridge.pathOf(row.id)).toBe("Tasks/Moved.md");
    expect(await text(files, "Tasks/Read.md")).toBeNull();
    expect(await text(files, "Tasks/Moved.md")).toContain("[[Books/Dune II]]");
  });

  test("a new file is indexed though the note it would follow moves away meanwhile", async () => {
    const files = memoryVaultFiles({ "A.md": "a\n", "Folder/Stays.md": "stays\n" });
    const errors: unknown[] = [];
    const vault = await openMemoryVault(files, { onError: (e) => errors.push(e) });
    const a = (await idOf(vault, "A"))!;
    const folder = (await idOf(vault, "Folder"))!;
    const execute = vault.runtime.execute.bind(vault.runtime);
    let moved: Promise<unknown> | null = null;
    const spy = spyOn(vault.runtime, "execute").mockImplementation((async (
      ...args: Parameters<typeof execute>
    ) => {
      if (args[0] === "doc.create" && !moved) {
        // Commits before the file's document is created; its own file waits for the rescan.
        moved = execute("doc.move", { id: a, parentId: folder });
        await waitFor(
          async () => (await vault.store.getDoc(a))?.document.parentId,
          (parent) => parent === folder,
        );
      }
      return execute(...args);
    }) as typeof execute);
    try {
      await files.write("B.md", "b\n");
      await vault.bridge.rescan(["B.md"]);
      await moved;
    } finally {
      spy.mockRestore();
    }
    expect(moved).not.toBeNull();
    expect(errors).toEqual([]);
    expect(await titles(vault)).toEqual(["B", "Folder", "  Stays", "  A"]);
  });

  // Starts an operation and resolves once it committed; `running` is the rest of it.
  async function committed(
    vault: Vault,
    operation: () => Promise<unknown>,
  ): Promise<{ running: Promise<unknown> }> {
    const told = Promise.withResolvers<void>();
    const handle = vault.bridge.handleEvents.bind(vault.bridge);
    const spy = spyOn(vault.bridge, "handleEvents").mockImplementation((events) => {
      spy.mockRestore();
      told.resolve();
      return handle(events);
    });
    const running = operation();
    await told.promise;
    return { running };
  }

  // Operations that commit while a rescan is applying a change, before their own files are written.
  describe("an operation that commits during a rescan", () => {
    // Runs `operation` right before the bridge's next transaction, up to its commit (its files wait
    // for the rescan). Returns a function that waits for all of it.
    function beforeBridge(vault: Vault, operation: () => Promise<unknown>) {
      const transaction = vault.runtime.transaction.bind(vault.runtime);
      let op: { running: Promise<unknown> } | null = null;
      const spy = spyOn(vault.runtime, "transaction").mockImplementation((async (
        ...args: Parameters<typeof transaction>
      ) => {
        spy.mockRestore();
        op = await committed(vault, operation);
        return transaction(...args);
      }) as typeof transaction);
      return async () => {
        expect(op).not.toBeNull();
        await op!.running;
        await vault.bridge.idle();
      };
    }

    test("keeps its edit of a note another program changed", async () => {
      const files = memoryVaultFiles({ "Note.md": "---\na: 1\nb: 1\n---\nTop.\n\nBottom.\n" });
      const vault = await openMemoryVault(files);
      const id = (await idOf(vault, "Note"))!;
      const getDoc = vault.store.getDoc.bind(vault.store);
      let op: { running: Promise<unknown> } | null = null;
      const spy = spyOn(vault.store, "getDoc").mockImplementation(async (...args) => {
        if (!op) {
          op = await committed(vault, () =>
            vault.runtime.transaction("Edit", async (ops) => {
              await ops.doc.updateBody({
                id,
                edits: [{ oldStr: "Bottom.", newStr: "Bottom, by an agent." }],
              });
              await ops.doc.setProperties({ id, set: { b: 2 } });
            }),
          );
        }
        return getDoc(...args);
      });
      await files.write("Note.md", "---\na: 2\nb: 1\n---\nTop, edited on disk.\n\nBottom.\n");
      await vault.bridge.rescan(["Note.md"]);
      spy.mockRestore();
      await op!.running;
      await vault.bridge.idle();
      expect(await text(files, "Note.md")).toBe(
        "---\na: 2\nb: 2\n---\nTop, edited on disk.\n\nBottom, by an agent.\n",
      );
      const row = await vault.store.getDoc(id);
      expect(row?.body?.markdown).toBe("Top, edited on disk.\n\nBottom, by an agent.\n");
      expect(row?.document.properties).toEqual({ a: 2, b: 2 });
    });

    test("keeps its edit of a note whose file another program deleted", async () => {
      const files = memoryVaultFiles({ "Folder/Note.md": "old\n", "Folder/Other.md": "other\n" });
      const vault = await openMemoryVault(files);
      const id = (await idOf(vault, "Note"))!;
      const done = beforeBridge(vault, () =>
        vault.runtime.ops.doc.updateBody({ id, markdown: "written meanwhile\n" }),
      );
      await files.remove("Folder", { recursive: true });
      await vault.bridge.rescan(["Folder"]);
      await done();
      expect(files.snapshot()).toEqual({ "Folder/Note.md": "written meanwhile\n" });
      expect(await titles(vault)).toEqual(["Folder", "  Note"]);
      expect(vault.bridge.pathOf(id)).toBe("Folder/Note.md");
    });

    // The bridge's transaction is already waiting for the writer when the operation commits: the
    // tightest order there is.
    for (const change of ["edited", "deleted"] as const) {
      test(`keeps its edit when the bridge waits right behind it (file ${change})`, async () => {
        const files = memoryVaultFiles({ "Note.md": "one\n\ntwo\n" });
        const vault = await openMemoryVault(files);
        const id = (await idOf(vault, "Note"))!;
        const { db } = vault.store.ports;
        const transaction = vault.runtime.transaction.bind(vault.runtime);
        const writing = Promise.withResolvers<void>();
        const queued = Promise.withResolvers<void>();
        const write = db.write.bind(db);
        let running: Promise<unknown> | null = null;
        const spies = [
          spyOn(vault.runtime, "transaction").mockImplementation((async (
            ...args: Parameters<typeof transaction>
          ) => {
            if (!running) {
              running = vault.runtime.ops.doc.updateBody({
                id,
                edits: [{ oldStr: "two", newStr: "two, by an agent" }],
              });
              // It holds the writer, and commits only once the bridge is in line.
              await writing.promise;
              const own = transaction(...args);
              queued.resolve();
              return own;
            }
            return transaction(...args);
          }) as typeof transaction),
          spyOn(db, "write").mockImplementationOnce(((fn: Parameters<typeof write>[0]) =>
            write(async (tx) => {
              const result = await fn(tx);
              writing.resolve();
              await queued.promise;
              return result;
            })) as typeof write),
        ];
        if (change === "edited") await files.write("Note.md", "one, on disk\n\ntwo\n");
        else await files.remove("Note.md");
        await vault.bridge.rescan(["Note.md"]);
        await running;
        await vault.bridge.idle();
        for (const spy of spies) spy.mockRestore();
        const expected =
          change === "edited" ? "one, on disk\n\ntwo, by an agent\n" : "one\n\ntwo, by an agent\n";
        expect(files.snapshot()).toEqual({ "Note.md": expected });
        expect((await vault.store.getDoc(id))?.body?.markdown).toBe(expected);
        expect(vault.bridge.pathOf(id)).toBe("Note.md");
      });
    }

    test("keeps the property it adds to a collection whose file is read again", async () => {
      const files = memoryVaultFiles();
      let during: (() => Promise<void>) | null = null;
      const vault = await openMemoryVault({
        ...files,
        async readText(path) {
          const data = await files.readText(path);
          const run = path === "Tasks/Tasks.base" ? during : null;
          if (run) {
            during = null;
            await run();
          }
          return data;
        },
      } as MemoryVaultFiles);
      const { database } = await vault.runtime.ops.database.create({
        workspaceId: vault.workspaceId,
        title: "Tasks",
      });
      let op: { running: Promise<unknown> } | null = null;
      during = async () => {
        op = await committed(vault, () =>
          vault.runtime.ops.database.addProperty({
            databaseId: database.id,
            name: "Note",
            type: "text",
          }),
        );
      };
      // What the watcher reports of the collection's own file.
      await vault.bridge.rescan(["Tasks/Tasks.base"]);
      await op!.running;
      await vault.bridge.idle();
      const def = await vault.runtime.ops.database.get({ id: database.id });
      expect(def.properties.map((p) => p.name)).toContain("Note");
      expect(await text(files, "Tasks/Tasks.base")).toContain("Note");
    });
  });

  test("rows deleted together with what they relate to stay deleted", async () => {
    const files = memoryVaultFiles({ "Keep.md": "keep\n" });
    const vault = await openMemoryVault(files);
    const { database } = await vault.runtime.ops.database.create({
      workspaceId: vault.workspaceId,
      title: "Tasks",
    });
    const property = await vault.runtime.ops.database.addProperty({
      databaseId: database.id,
      name: "After",
      type: "relation",
      config: { relation: { databaseId: database.id } },
    });
    const a = await vault.runtime.ops.database.createRow({ databaseId: database.id, title: "A" });
    await vault.runtime.ops.database.createRow({
      databaseId: database.id,
      title: "Bee",
      values: { [property.id]: [a.id] },
    });
    await files.remove("Tasks/A.md");
    await files.remove("Tasks/Bee.md");
    await vault.bridge.rescan(["Tasks/A.md", "Tasks/Bee.md"]);
    await vault.bridge.idle();
    expect(await titles(vault)).toEqual(["Keep", "Tasks"]);
    expect(Object.keys(files.snapshot())).toEqual(["Keep.md", "Tasks/Tasks.base"]);
  });

  test("an operation racing an unprocessed external edit is merged", async () => {
    const files = memoryVaultFiles({ "Note.md": "Top.\n\nBottom.\n" });
    const vault = await openMemoryVault(files);
    const id = (await idOf(vault, "Note"))!;
    await files.write("Note.md", "Top, edited on disk.\n\nBottom.\n");
    await vault.runtime.ops.doc.updateBody({
      id,
      edits: [{ oldStr: "Bottom.", newStr: "Bottom, by an agent." }],
    });
    expect(await text(files, "Note.md")).toBe("Top, edited on disk.\n\nBottom, by an agent.\n");
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe(
      "Top, edited on disk.\n\nBottom, by an agent.\n",
    );
  });

  test("an operation that commits while a merged file is written keeps its edit", async () => {
    const files = memoryVaultFiles({
      "Note.md": "---\na: 1\nb: 1\n---\nTop.\n\nMiddle.\n\nBottom.\n",
    });
    let during: (() => Promise<void>) | null = null;
    const vault = await openMemoryVault({
      ...files,
      async write(path, data) {
        const written = await files.write(path, data);
        const run = path === "Note.md" ? during : null;
        if (run) {
          during = null;
          await run();
        }
        return written;
      },
    } as MemoryVaultFiles);
    const id = (await idOf(vault, "Note"))!;
    let op: { running: Promise<unknown> } | null = null;
    during = async () => {
      op = await committed(vault, () =>
        vault.runtime.transaction("Edit", async (ops) => {
          await ops.doc.updateBody({
            id,
            edits: [{ oldStr: "Middle.", newStr: "Middle, by someone else." }],
          });
          await ops.doc.setProperties({ id, set: { b: 2 } });
        }),
      );
    };
    await files.write(
      "Note.md",
      "---\na: 2\nb: 1\n---\nTop, edited on disk.\n\nMiddle.\n\nBottom.\n",
    );
    await vault.runtime.ops.doc.updateBody({
      id,
      edits: [{ oldStr: "Bottom.", newStr: "Bottom, by an agent." }],
    });
    expect(op).not.toBeNull();
    await op!.running;
    await vault.bridge.idle();
    const body = "Top, edited on disk.\n\nMiddle, by someone else.\n\nBottom, by an agent.\n";
    expect(files.snapshot()).toEqual({ "Note.md": `---\na: 2\nb: 2\n---\n${body}` });
    const row = await vault.store.getDoc(id);
    expect(row?.body?.markdown).toBe(body);
    expect(row?.document.properties).toEqual({ a: 2, b: 2 });
  });

  test("a file that could not be written is not overwritten from disk, and is written later", async () => {
    const files = memoryVaultFiles({ "Note.md": "First.\n", "Other.md": "Other.\n" });
    let failing = false;
    const vault = await openMemoryVault({
      ...files,
      async write(path, data) {
        if (failing && path === "Note.md") throw new Error("disk full");
        return files.write(path, data);
      },
    } as MemoryVaultFiles);
    const id = (await idOf(vault, "Note"))!;
    const other = (await idOf(vault, "Other"))!;
    failing = true;
    await vault.runtime.ops.doc.updateBody({ id, markdown: "First.\n\nBy an agent.\n" });
    expect(vault.status().error).toContain("disk full");
    expect(await text(files, "Note.md")).toBe("First.\n");
    // Another program touches the file: the agent's edit is not undone from disk.
    await files.write("Note.md", "First, edited on disk.\n");
    await vault.bridge.rescan(["Note.md"]);
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe("First.\n\nBy an agent.\n");
    // The next write writes it too, merged with what the other program wrote.
    failing = false;
    await vault.runtime.ops.doc.updateBody({ id: other, markdown: "Other, changed.\n" });
    expect(await text(files, "Note.md")).toBe("First, edited on disk.\n\nBy an agent.\n");
    await vault.bridge.rescan(["Note.md"]);
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe(
      "First, edited on disk.\n\nBy an agent.\n",
    );
  });

  describe("a folder that does not take what is written", () => {
    // Refuses every write while `why` is set, as a read-only or full folder does.
    function refusing(before: Record<string, string>) {
      const files = memoryVaultFiles(before);
      const state = { why: null as Error | null, port: files as VaultFiles };
      const refuse =
        <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          if (state.why) throw state.why;
          return run(...args);
        };
      state.port = {
        ...files,
        write: refuse(files.write),
        replace: refuse(files.replace),
        move: refuse(files.move),
        mkdir: refuse(files.mkdir),
        remove: refuse(files.remove),
      };
      return { files, state };
    }
    const denied = () => Object.assign(new Error("EROFS: read-only"), { code: "EROFS" });
    const DENIED =
      "The folder does not let Lydie write to it, or another program is holding the file.";

    test("the pages say so, are kept, and are written when it takes them again", async () => {
      const { files, state } = refusing({ "Note.md": "old\n", "Other.md": "other\n" });
      const vault = await openTestVault(join(tempDir(), "not-on-disk"), {
        files: state.port,
        onError: () => {},
        retryMs: 5,
      });
      const told: unknown[] = [];
      vault.unsaved.subscribe(() => told.push(vault.unsaved.get()?.reason ?? null));
      const id = (await idOf(vault, "Note"))!;
      expect(vault.unsaved.get()).toBeNull();
      state.why = denied();
      await vault.runtime.ops.doc.updateBody({ id, markdown: "new\n" });
      const made = await vault.runtime.ops.doc.create({
        workspaceId: vault.workspaceId,
        title: "Made",
      });
      expect(vault.unsaved.get()).toEqual({ ids: [id, made.id], reason: DENIED });
      expect((await vault.store.getDoc(id))?.body?.markdown).toBe("new\n");
      expect(await text(files, "Note.md")).toBe("old\n");

      state.why = null;
      await waitFor(
        () => vault.unsaved.get(),
        (unsaved) => unsaved === null,
      );
      expect(vault.unsaved.get()).toBeNull();
      expect(told).toEqual([DENIED, DENIED, null]);
      expect(await text(files, "Note.md")).toBe("new\n");
      expect(await text(files, "Made.md")).toBe(`---\nid: ${made.id}\n---\n`);
    });

    for (const theirs of [null, "Top, theirs.\n\nBottom.\n"]) {
      test(`closing meanwhile loses nothing${theirs ? ", and what another program wrote is merged" : ""}`, async () => {
        const { files, state } = refusing({
          "Note.md": "Top.\n\nBottom.\n",
          "Renamed.md": "r\n",
          "Trashed.md": "t\n",
        });
        const folder = join(tempDir(), "not-on-disk");
        const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
        const options = { files: state.port, databasePath, onError: () => {}, retryMs: 60_000 };
        const vault = await openTestVault(folder, options);
        const { ops } = vault.runtime;
        const { workspaceId } = vault;
        const ids = {
          note: (await idOf(vault, "Note"))!,
          renamed: (await idOf(vault, "Renamed"))!,
          trashed: (await idOf(vault, "Trashed"))!,
        };
        const tasks = (await ops.database.create({ workspaceId, title: "Tasks" })).database;
        state.why = denied();
        await ops.doc.updateBody({ id: ids.note, markdown: "Top.\n\nBottom, ours.\n" });
        await ops.doc.rename({ id: ids.renamed, title: "New name" });
        await ops.doc.delete({ id: ids.trashed });
        const parent = await ops.doc.create({ workspaceId, title: "Parent", markdown: "p\n" });
        const child = await ops.doc.create({ workspaceId, title: "Child", parentId: parent.id });
        await ops.database.addProperty({ databaseId: tasks.id, name: "Due", type: "date" });
        await vault.close();

        if (theirs) await files.write("Note.md", theirs);
        // Opened while the folder still refuses, then again when it does not.
        const still = await openTestVault(folder, options);
        expect(still.unsaved.get()?.reason).toBe(DENIED);
        expect((await still.store.getDoc(ids.note))?.body?.markdown).toBe(
          "Top.\n\nBottom, ours.\n",
        );
        await still.close();
        state.why = null;
        const again = await openTestVault(folder, options);
        expect(again.unsaved.get()).toBeNull();
        expect(await text(files, "Note.md")).toBe(
          theirs ? "Top, theirs.\n\nBottom, ours.\n" : "Top.\n\nBottom, ours.\n",
        );
        expect(await text(files, "New name.md")).toBe("r\n");
        expect(await text(files, "Renamed.md")).toBeNull();
        expect(await text(files, "Trashed.md")).toBeNull();
        expect(await text(files, ".trash/Trashed.md")).toBe("t\n");
        expect(await text(files, "Parent.md")).toContain("p\n");
        expect(await text(files, "Parent/Child.md")).toContain(child.id);
        expect(await text(files, "Tasks/Tasks.base")).toContain("Due");
        const before = await workspaceOf(again);
        await again.close();
        // Nothing is left marked.
        const last = await openTestVault(folder, options);
        expect(last.index.read).toBe(0);
        expect(await workspaceOf(last)).toEqual(before);
      });
    }

    const isMarked = (row: { hash: string }) => row.hash.split(":")[0]!.endsWith("!");

    // The app ends while the folder is busy: nothing of the queue behind that is written.
    test("what waits its turn when the app ends is written by the next one", async () => {
      const files = memoryVaultFiles({ "Note.md": "old\n", "Folder/Stays.md": "s\n" });
      const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
      const folder = join(tempDir(), "not-on-disk");
      const stuck = Promise.withResolvers<void>();
      const reached = Promise.withResolvers<void>();
      let busy = false;
      const first = await openTestVault(folder, {
        databasePath,
        files: {
          ...files,
          async move(from, to) {
            if (busy) {
              reached.resolve();
              await stuck.promise;
            }
            return files.move(from, to);
          },
        },
      });
      const { ops } = first.runtime;
      const { workspaceId } = first;
      const note = (await idOf(first, "Note"))!;
      busy = true;
      const all: Promise<unknown>[] = [
        ops.doc.rename({ id: (await idOf(first, "Folder"))!, title: "Folder 2" }),
      ];
      await reached.promise;
      const made = uuid();
      all.push(ops.doc.create({ workspaceId, id: made, title: "Made", markdown: "made\n" }));
      all.push(ops.doc.updateBody({ id: note, markdown: "new\n" }));
      const marked = async () => (await first.store.fileIndex.list(workspaceId)).filter(isMarked);
      await waitFor(marked, (rows) => rows.length === 3);
      // As a browser leaves it when the tab dies between making a file and filling it.
      const left = memoryVaultFiles({ ...files.snapshot({ lydie: true }), "Made.md": "" });
      // The database as it is now; the first one still has its own open.
      const copy = join(tempDir("lydie-db-"), "copy.sqlite");
      await first.store.db.execute("VACUUM INTO ?", [copy]).catch(async () => {
        await first.store.db.writeLock((tx) => tx.execute(`VACUUM INTO '${copy}'`));
      });

      const again = await openTestVault(folder, { databasePath: copy, files: left });
      expect(again.unsaved.get()).toBeNull();
      expect(left.snapshot()).toEqual({
        "Note.md": "new\n",
        "Folder 2/Stays.md": "s\n",
        "Made.md": `---\nid: ${made}\n---\nmade\n`,
      });
      expect((await titles(again)).sort()).toEqual(["  Stays", "Folder 2", "Made", "Note"]);
      expect(again.bridge.pathOf(note)).toBe("Note.md");
      const rows = await again.store.fileIndex.list(workspaceId);
      expect(rows.filter(isMarked)).toEqual([]);
      stuck.resolve();
      await Promise.all(all);
      expect(await marked()).toEqual([]);
    });

    test("what the app ended on right after the commit is written by the next one", async () => {
      const files = memoryVaultFiles({
        "Note.md": "old\n",
        "Moves.md": "m\n",
        "Folder/A.md": "a\n",
      });
      const options = { files, databasePath: join(tempDir("lydie-db-"), "workspace.sqlite") };
      const folder = join(tempDir(), "not-on-disk");
      const first = await openTestVault(folder, options);
      const handle = spyOn(first.bridge, "handleEvents").mockResolvedValue();
      const { id } = await first.runtime.ops.doc.create({
        workspaceId: first.workspaceId,
        title: "Made",
        markdown: "made\n",
      });
      const { ops } = first.runtime;
      const note = (await idOf(first, "Note"))!;
      await ops.doc.rename({ id: note, title: "Renamed" });
      await ops.doc.setProperties({ id: note, set: { a: 1 } });
      const parentId = (await idOf(first, "Folder"))!;
      await ops.doc.move({ id: (await idOf(first, "Moves"))!, parentId });
      handle.mockRestore();
      await first.close();
      await openTestVault(folder, options);
      expect(files.snapshot()).toEqual({
        "Made.md": `---\nid: ${id}\n---\nmade\n`,
        "Renamed.md": "---\na: 1\n---\nold\n",
        "Folder/A.md": "a\n",
        "Folder/Moves.md": "m\n",
      });
    });

    test("the reason is said so that a person can act on it", () => {
      const coded = (code: string) => whyUnsaved(Object.assign(new Error("raw"), { code }));
      expect(coded("EACCES")).toBe(DENIED);
      expect(whyUnsaved(new DOMException("raw", "NoModificationAllowedError"))).toBe(DENIED);
      expect(coded("ENOSPC")).toBe(
        "This device is out of storage space. Free up some space, then try again.",
      );
      expect(coded("EIO")).toBe("The folder cannot be reached. Is its disk connected?");
      expect(whyUnsaved(new Error("Something else"))).toBe("Something else");
    });
  });

  test("a conflicting edit keeps both versions and flags the document", async () => {
    const files = memoryVaultFiles({ "Note.md": "Line.\n" });
    const vault = await openMemoryVault(files);
    const id = (await idOf(vault, "Note"))!;
    await files.write("Note.md", "Line from disk.\n");
    await vault.runtime.ops.doc.updateBody({ id, markdown: "Line from the agent.\n" });
    const snap = files.snapshot();
    expect(snap["Note.md"]).toBe("Line from disk.\n");
    const copy = Object.keys(snap).find((p) => p.startsWith("Note.conflict-"))!;
    expect(snap[copy]).toBe("Line from the agent.\n");
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe("Line from disk.\n");
    const flagged = await vault.store.conflicts.list(vault.workspaceId);
    expect(flagged.map((c) => [c.id, c.kind])).toEqual([[id, "file"]]);
  });
});

describe("databases", () => {
  test("a database is a folder with its .base file; renaming it renames both", async () => {
    const files = memoryVaultFiles({ "Home.md": "Embedded: ![[Tasks.base]]\n" });
    const vault = await openMemoryVault(files);
    const ops = vault.runtime.ops;
    const tasks = await ops.database.create({ workspaceId: vault.workspaceId, title: "Tasks" });
    const status = await ops.database.addProperty({
      databaseId: tasks.database.id,
      name: "Status",
      type: "select",
      config: { options: [{ name: "Todo", color: "gray" }] },
    });
    await ops.database.createRow({
      databaseId: tasks.database.id,
      title: "Read it",
      values: { [status.id]: "Todo" },
    });
    const base = parseYaml((await text(files, "Tasks/Tasks.base"))!) as { lydie: { id: string } };
    expect(base.lydie.id).toBe(tasks.database.id);
    expect(await text(files, "Tasks/Read it.md")).toContain("Status: Todo\n");

    await ops.doc.rename({ id: tasks.database.id, title: "Chores" });
    expect(Object.keys(files.snapshot())).toEqual([
      "Chores/Chores.base",
      "Chores/Read it.md",
      "Home.md",
    ]);
    expect(await text(files, "Home.md")).toBe("Embedded: ![[Chores.base]]\n");
    expect(await text(files, "Chores/Chores.base")).toContain('file.inFolder("Chores")');

    // Deleting the .base elsewhere turns the folder back into a page.
    await files.remove("Chores/Chores.base");
    await vault.bridge.rescan(["Chores/Chores.base"]);
    const { databases } = await vault.runtime.ops.database.list({ workspaceId: vault.workspaceId });
    expect(databases).toEqual([]);
    expect(await files.stat("Chores/Read it.md")).toMatchObject({ kind: "file" });
  });
});
