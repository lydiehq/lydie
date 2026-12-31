// What the bridge does where a sync peer, an operation and another program meet one file, and what
// that changed for a folder without a peer.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import type { VaultFiles } from "./files.ts";
import { memoryVaultFiles } from "./memory-files.ts";
import type { MemoryVaultFiles } from "./memory-files.ts";
import { cleanup, openTestVault, tempDir } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const open = (files: VaultFiles) => openTestVault(join(tempDir(), "not-on-disk"), { files });

// Memory files where another program is first at the next move of `from`.
function raced(files: MemoryVaultFiles, from: string, first: () => Promise<unknown>): VaultFiles {
  let waiting = true;
  return {
    ...files,
    async move(a, b) {
      if (waiting && a === from) {
        waiting = false;
        await first();
      }
      return files.move(a, b);
    },
  };
}

const idOf = (vault: Vault, path: string) => vault.bridge.idOf(path)!;

describe("an operation's move of a file another program moved first", () => {
  test("a rename keeps the document, with one file", async () => {
    const files = memoryVaultFiles({ "Note.md": "note\n" });
    const vault = await open(raced(files, "Note.md", () => files.move("Note.md", "Sub/Moved.md")));
    const id = idOf(vault, "Note");
    await vault.runtime.ops.doc.rename({ id, title: "New" });
    expect(Object.values(files.snapshot())).toEqual(["note\n"]);
    const path = vault.bridge.pathOf(id)!;
    expect(files.snapshot()[path]).toBe("note\n");
    const doc = (await vault.store.getDoc(id))!.document;
    expect(`${doc.title}.md`).toBe(path.slice(path.lastIndexOf("/") + 1));
  });

  test("a delete finds the file and trashes it", async () => {
    const files = memoryVaultFiles({ "Note.md": "note\n" });
    const vault = await open(raced(files, "Note.md", () => files.move("Note.md", "Moved.md")));
    await vault.runtime.ops.doc.delete({ id: idOf(vault, "Note") });
    expect(files.snapshot()).toEqual({ ".trash/Moved.md": "note\n" });
  });
});

test("properties set here and by another program at once merge by key", async () => {
  const files = memoryVaultFiles({ "Note.md": "body\n" });
  const vault = await open(files);
  await files.write("Note.md", "---\ntheirs: 1\n---\nbody\n");
  await vault.runtime.ops.doc.setProperties({ id: idOf(vault, "Note"), set: { ours: 2 } });
  expect(files.snapshot()).toEqual({ "Note.md": "---\ntheirs: 1\nours: 2\n---\nbody\n" });
});

test("a trashed folder stays in the trash when what was in it is restored", async () => {
  const files = memoryVaultFiles({ "Folder/Note.md": "note\n" });
  const vault = await open(files);
  const [folder, note] = [idOf(vault, "Folder"), idOf(vault, "Folder/Note")];
  await vault.runtime.ops.doc.delete({ id: folder });
  await vault.runtime.ops.doc.restore({ id: note });
  await vault.bridge.rescan([".trash/Folder"]);
  expect((await vault.store.getDoc(folder))?.document.deletedAt).toBeString();
});

test("a collection restored with a folder that moved meanwhile names where it is now", async () => {
  const files = memoryVaultFiles({ "Outer/Inner/Note.md": "note\n" });
  const vault = await open(files);
  const { ops } = vault.runtime;
  const inner = idOf(vault, "Outer/Inner");
  await ops.database.create({
    workspaceId: vault.workspaceId,
    title: "Tasks",
    parentId: inner,
  });
  await ops.doc.delete({ id: inner });
  await ops.doc.rename({ id: idOf(vault, "Outer"), title: "Renamed" });
  await ops.doc.restore({ id: inner });
  expect(files.snapshot()["Renamed/Inner/Tasks/Tasks.base"]).toContain(
    'file.inFolder("Renamed/Inner/Tasks")',
  );
});

test("a note moved out of its folder while closed is the same note, where a peer is to come", async () => {
  const id = "0193a7c0-0000-7000-8000-0000000000aa";
  const note = `---\nid: ${id}\n---\nnote\n`;
  const files = memoryVaultFiles({ "Note.md": note, "Note/Child.md": "child\n" });
  const options = { files, databasePath: join(tempDir(), "workspace.sqlite"), hasPeer: true };
  const folder = join(tempDir(), "not-on-disk");
  const before = await openTestVault(folder, options);
  const child = idOf(before, "Note/Child");
  await before.close();
  await files.move("Note.md", "Moved.md");
  const vault = await openTestVault(folder, options);
  expect(vault.bridge.pathOf(id)).toBe("Moved.md");
  expect(idOf(vault, "Note")).not.toBe(id);
  const doc = (await vault.store.getDoc(child))!.document;
  expect([doc.id, doc.parentId]).toEqual([child, idOf(vault, "Note")]);
});

describe("a sync peer's change", () => {
  const changed = (vault: Vault, id: string, text: string) => {
    const peer = vault.bridge.attachPeer(() => {});
    return peer.run(async (folder) => {
      const doc = (await folder.read([id])).documents.get(id)!;
      return folder.apply([{ ...doc, title: "Named elsewhere", text }]);
    });
  };

  test("is written as given, without rewriting links, and is no outside edit", async () => {
    const files = memoryVaultFiles({ "Note.md": "note\n", "Other.md": "see [[Note]]\n" });
    const vault = await open(files);
    const id = idOf(vault, "Note");
    const outside: string[] = [];
    vault.bridge.onExternalChange(({ ids }) => outside.push(...ids));
    const text = `---\nid: ${id}\nstatus:   open\n---\n*  by hand\n`;
    expect((await changed(vault, id, text)).status).toBe("applied");
    await vault.bridge.rescan();
    expect(files.snapshot()).toEqual({
      "Named elsewhere.md": text,
      "Other.md": "see [[Note]]\n",
    });
    expect(outside).toEqual([]);
    const row = (await vault.store.getDoc(id))!;
    expect(row.body?.markdown).toBe("*  by hand\n");
    expect(row.document.properties).toEqual({ status: "open" });
  });

  test("does not go over an edit another program just made: that is read first", async () => {
    const files = memoryVaultFiles({ "Note.md": "note\n" });
    const vault = await open(files);
    const id = idOf(vault, "Note");
    await files.write("Note.md", "edited\n");
    expect((await changed(vault, id, "elsewhere\n")).status).toBe("changed");
    expect(files.snapshot()).toEqual({ "Note.md": "edited\n" });
    expect((await vault.store.getDoc(id))?.body?.markdown).toBe("edited\n");
  });

  test("what it may not edit keeps its links when what they name is renamed here", async () => {
    const files = memoryVaultFiles({
      "Note.md": "note\n",
      "Mine.md": "see [[Note]]\n",
      "Theirs.md": "see [[Note]]\n",
    });
    const vault = await open(files);
    const theirs = idOf(vault, "Theirs");
    vault.bridge.attachPeer(() => {}, { mayEdit: (id) => id !== theirs });
    await vault.runtime.ops.doc.rename({ id: idOf(vault, "Note"), title: "New" });
    expect(files.snapshot()).toEqual({
      "New.md": "note\n",
      "Mine.md": "see [[New]]\n",
      "Theirs.md": "see [[Note]]\n",
    });
  });

  test("a conflict copy is a document of its own, whose id the peer is told", async () => {
    const files = memoryVaultFiles({ "Note.md": "note\n" });
    const vault = await open(files);
    const peer = vault.bridge.attachPeer(() => {});
    const id = idOf(vault, "Note");
    const copy = await peer.run((folder) => folder.keepConflict(id, "mine\n", []));
    expect(files.snapshot()[vault.bridge.pathOf(copy!)!]).toBe("mine\n");
    expect(await peer.run((folder) => folder.keepConflict("nowhere", "mine\n", []))).toBeNull();
  });
});
