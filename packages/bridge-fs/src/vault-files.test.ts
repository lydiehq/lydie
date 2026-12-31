// The files an Obsidian vault already has: found where they are, listed, and exported with links
// that still reach them.
import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { addAttachment, collectBlobs, exportWorkspace } from "@lydie/runtime";

import {
  cleanup,
  fixtureVault,
  hashes,
  openTestVault,
  snapshot,
  tempDir,
  writeFixture,
} from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const NOTE = [
  "![[image.png]]",
  "![[Trips/photo.jpg|300]]",
  "![Map](../assets/old%20map.png)",
  "![Beside](<beside me.png>)",
  "",
].join("\n");

const VAULT = {
  ".obsidian/app.json": JSON.stringify({ attachmentFolderPath: "assets" }),
  ".obsidian/icon.png": "not a file of the vault",
  "assets/image.png": "IMAGE",
  "assets/old map.png": "MAP",
  "Trips/photo.jpg": "PHOTO",
  "Trips/beside me.png": "BESIDE",
  "Trips/Rome.md": NOTE,
};

async function filesOf(vault: Vault): Promise<Record<string, string>> {
  const { attachments } = await vault.runtime.ops.attachment.list({
    workspaceId: vault.workspaceId,
  });
  const out: Record<string, string> = {};
  for (const a of attachments) {
    const bytes = await vault.blob.get(a.sha256);
    out[a.filename] = `${a.contentType} ${bytes ? new TextDecoder().decode(bytes) : "missing"}`;
  }
  return out;
}

const FOUND = {
  "image.png": "image/png IMAGE",
  "old map.png": "image/png MAP",
  "photo.jpg": "image/jpeg PHOTO",
  "beside me.png": "image/png BESIDE",
};

test("the images of an Obsidian vault are its attachments, and opening writes nothing", async () => {
  const folder = fixtureVault(VAULT);
  const before = hashes(folder);
  const vault = await openTestVault(folder);
  expect(await filesOf(vault)).toEqual(FOUND);
  expect(hashes(folder)).toEqual(before);
  expect(
    Object.keys(snapshot(folder, { lydie: true })).filter((p) => p.startsWith(".lydie/")),
  ).toEqual([".lydie/workspace.json"]);
});

test("an export keeps every image where the notes' links look for it", async () => {
  const vault = await openTestVault(fixtureVault(VAULT));
  const source = { read: vault.store.ports.db.read.bind(vault.store.ports.db), blob: vault.blob };
  const files: Record<string, string> = {};
  for await (const e of exportWorkspace(source, vault.workspaceId)) {
    files[e.path] = typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data);
  }
  expect(files).toMatchObject({
    "assets/image.png": "IMAGE",
    "assets/old map.png": "MAP",
    "Trips/photo.jpg": "PHOTO",
    "Trips/beside me.png": "BESIDE",
  });
  expect(files["Trips/Rome.md"]).toEndWith(NOTE);
  // The export opens as a workspace with the same files and no page for their folder.
  const copy = await openTestVault(fixtureVault(files));
  expect(await filesOf(copy)).toEqual(FOUND);
  const tree = await copy.store.listTree(copy.workspaceId);
  expect(tree.map((d) => d.title).sort()).toEqual(["Rome", "Trips"]);
});

test("files that share a name are called by their paths", async () => {
  const vault = await openTestVault(
    fixtureVault({ "A/image.png": "one", "B/image.png": "two", "B/other.png": "three" }),
  );
  expect(await filesOf(vault)).toEqual({
    "A/image.png": "image/png one",
    "B/image.png": "image/png two",
    "other.png": "image/png three",
  });
});

test("files added, replaced, moved and deleted by another program are followed", async () => {
  const folder = fixtureVault(VAULT);
  const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
  const vault = await openTestVault(folder, { databasePath });
  writeFixture(folder, "Trips/new.png", "NEW");
  writeFixture(folder, "assets/image.png", "IMAGE 2");
  rmSync(join(folder, "Trips/photo.jpg"));
  await vault.bridge.rescan();
  await vault.bridge.idle();
  const { "photo.jpg": _gone, ...rest } = FOUND;
  const now = { ...rest, "image.png": "image/png IMAGE 2", "new.png": "image/png NEW" };
  expect(await filesOf(vault)).toEqual(now);
  await vault.close();
  // While closed.
  writeFixture(folder, "later.pdf", "PDF");
  const again = await openTestVault(folder, { databasePath });
  expect(await filesOf(again)).toEqual({ ...now, "later.pdf": "application/pdf PDF" });
});

test("adding an image the vault has, and deleting it again, leaves the vault's own file", async () => {
  const folder = fixtureVault(VAULT);
  const vault = await openTestVault(folder);
  const added = await addAttachment(vault.runtime, vault.blob, {
    workspaceId: vault.workspaceId,
    filename: "pasted.jpg",
    contentType: "image/jpeg",
    data: new TextEncoder().encode("PHOTO"),
  });
  await vault.bridge.idle();
  expect(snapshot(folder)["assets/pasted.jpg"]).toBe("PHOTO");
  await vault.runtime.ops.attachment.delete({ id: added.id });
  await vault.runtime.ops.attachment.purge({ id: added.id });
  await collectBlobs({ db: vault.store.ports.db, blob: vault.blob }, { graceMs: -1 });
  await vault.bridge.idle();
  expect(snapshot(folder)["Trips/photo.jpg"]).toBe("PHOTO");
  expect(await filesOf(vault)).toEqual(FOUND);
});

test("a file of the vault that someone deletes in Lydie stays deleted after a restart", async () => {
  const folder = fixtureVault(VAULT);
  const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
  const vault = await openTestVault(folder, { databasePath });
  const { attachments } = await vault.runtime.ops.attachment.list({
    workspaceId: vault.workspaceId,
  });
  const photo = attachments.find((a) => a.filename === "photo.jpg")!;
  await vault.runtime.ops.attachment.delete({ id: photo.id });
  await vault.close();
  const again = await openTestVault(folder, { databasePath });
  const { "photo.jpg": _gone, ...rest } = FOUND;
  expect(await filesOf(again)).toEqual(rest);
  expect(snapshot(folder)["Trips/photo.jpg"]).toBe("PHOTO");
  await again.runtime.ops.attachment.restore({ id: photo.id });
  expect(await filesOf(again)).toEqual(FOUND);
});

test("an export keeps front matter Lydie has no property for, and the folder's settings", async () => {
  const head = "location: { lat: 41.9, lon: 12.5 } # Rome\nscores: [1, 2]\nstate: draft\n---\n";
  const vault = await openTestVault(
    fixtureVault({
      ".obsidian/app.json": JSON.stringify({ attachmentFolderPath: "assets" }),
      ".lydie/workspace.json": JSON.stringify({
        version: 1,
        workspaceId: "01938000-0000-7000-8000-000000000001",
        exclude: ["Old"],
        linkFormat: "markdown",
      }),
      "Rome.md": `---\n${head}Body\n`,
      "Windows.md": "---\r\na: 1\r\n---\r\nBody\r\n",
      "Plain.md": "Body\n",
      "Empty/": "",
    }),
  );
  const id = async (title: string) =>
    (await vault.store.listTree(vault.workspaceId)).find((d) => d.title === title)!.id;
  await vault.runtime.ops.doc.setProperties({ id: await id("Rome"), set: { state: "done" } });
  const files: Record<string, string> = {};
  const source = { read: vault.store.ports.db.read.bind(vault.store.ports.db), blob: vault.blob };
  for await (const e of exportWorkspace(source, vault.workspaceId)) files[e.path] = String(e.data);
  expect(files["Rome.md"]).toBe(
    `---\nid: ${await id("Rome")}\n${head.replace("draft", "done")}Body\n`,
  );
  expect(files["Windows.md"]).toBe(`---\r\nid: ${await id("Windows")}\r\na: 1\r\n---\r\nBody\r\n`);
  expect(files["Plain.md"]).toBe(`---\nid: ${await id("Plain")}\n---\nBody\n`);
  expect(files["Empty/"]).toBe("");
  expect(JSON.parse(files[".lydie/workspace.json"]!)).toEqual({
    version: 1,
    workspaceId: "01938000-0000-7000-8000-000000000001",
    attachmentsFolder: "assets",
    exclude: ["Old"],
    linkFormat: "markdown",
  });
});
