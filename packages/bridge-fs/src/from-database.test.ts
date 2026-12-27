// A workspace that lived only in a database becomes a folder: every document keeps its id, place,
// title, properties and body, the trash stays the trash, and threads, snapshots and layouts come
// along.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

import { addAttachment, createRuntime, createSnapshotVersions } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { extractBody } from "./content.ts";
import { finishFolderFrom, FolderMismatchError, writeFolderFrom } from "./from-database.ts";
import { memoryVaultFiles } from "./memory-files.ts";
import type { MemoryVaultFiles } from "./memory-files.ts";
import { openVaultWith, runnableOperations } from "./open-vault.ts";
import type { Vault } from "./open-vault.ts";
import { cleanup, tempDir, workspaceOf } from "./test-utils.ts";
import { createFileVersionStore } from "./version-store.ts";

const WORKSPACE = "0194c2a0-0000-7000-8000-0000000000aa";
const LAYOUT = `window:${WORKSPACE}:main`;

const closing: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of closing.splice(0).reverse()) await item.close();
  await cleanup();
});

async function store(): Promise<Store> {
  const opened = await openNodeStore({ path: join(tempDir("lydie-db-"), "db.sqlite") });
  closing.push(opened);
  return opened;
}

// The browser's workspace as it was: a database with the runtime over it, nothing on disk.
async function databaseWorkspace() {
  const db = await store();
  const { blob } = createMemoryPorts();
  const runtime = createRuntime({
    ...db.ports,
    registry: runnableOperations(),
    blob,
    versions: createSnapshotVersions(db.versions, { windowMs: 0 }),
    extract: extractBody,
    actor: { type: "user", id: "local" },
  });
  const ops = runtime.ops;
  const ws = WORKSPACE;
  const projects = await ops.doc.create({ workspaceId: ws, title: "Projects", markdown: "All.\n" });
  const plan = await ops.doc.create({
    workspaceId: ws,
    parentId: projects.id,
    title: "Plan",
    markdown: "See [[Ideas]] and ![[photo.png]].\n",
    properties: { tags: ["work"], icon: "🗺️" },
  });
  const archive = await ops.doc.create({
    workspaceId: ws,
    parentId: projects.id,
    title: "Archive",
  });
  await ops.doc.move({ id: plan.id, parentId: projects.id, beforeId: archive.id });
  const ideas = await ops.doc.create({ workspaceId: ws, title: "Ideas", markdown: "- one\n" });
  await ops.doc.updateBody({ id: ideas.id, markdown: "- one\n- two\n" });
  await ops.doc.create({ workspaceId: ws, title: "What? A/B", markdown: "odd\n" });
  const books = await ops.database.create({ workspaceId: ws, title: "Books" });
  const author = await ops.database.addProperty({
    databaseId: books.database.id,
    name: "Author",
    type: "text",
  });
  await ops.database.createRow({
    databaseId: books.database.id,
    title: "Dune",
    values: { [author.id]: "Herbert" },
  });
  await addAttachment(runtime, blob, {
    workspaceId: ws,
    documentId: plan.id,
    filename: "photo.png",
    contentType: "image/png",
    data: new TextEncoder().encode("PNGDATA"),
  });
  // A trashed page with a child, and a trashed page named like a live one.
  const old = await ops.doc.create({ workspaceId: ws, title: "Old", markdown: "old\n" });
  await ops.doc.create({ workspaceId: ws, parentId: old.id, title: "Older", markdown: "older\n" });
  await ops.doc.delete({ id: old.id });
  const twin = await ops.doc.create({
    workspaceId: ws,
    parentId: projects.id,
    title: "Ideas",
    markdown: "twin\n",
  });
  await ops.doc.delete({ id: twin.id });
  await ops.thread.create({ documentId: ideas.id, body: "Check this", quote: "two" });
  await ops.favorite.add({ documentId: plan.id });
  await db.layouts.save(LAYOUT, { windows: [{ id: "main" }] });
  return { db, blob, runtime, ids: { ideas: ideas.id, old: old.id, twin: twin.id, plan: plan.id } };
}

async function openFolder(files: MemoryVaultFiles, versionFiles: MemoryVaultFiles) {
  const db = await store();
  const vault = await openVaultWith({
    folder: "My notes",
    files,
    databasePath: "index",
    openStore: async () => db,
    versionFiles,
  });
  closing.push(vault);
  return vault;
}

test("the folder holds the workspace, its trash, snapshots, threads and layouts", async () => {
  const { db, blob, ids } = await databaseWorkspace();
  const source = { store: db, blob, workspaceId: WORKSPACE };
  const files = memoryVaultFiles();
  const versionFiles = memoryVaultFiles();
  await writeFolderFrom(source, files, versionFiles);
  const vault: Vault = await openFolder(files, versionFiles);
  await finishFolderFrom(source, vault, { layouts: [LAYOUT] });

  const tree = files.snapshot();
  expect(tree["Projects/Plan.md"]).toContain("See [[Ideas]]");
  expect(tree["attachments/photo.png"]).toBe("PNGDATA");
  expect(tree[".trash/Old/Older.md"]).toContain("older");
  expect(tree[".trash/Ideas.md"]).toContain("twin");

  const threads = await vault.runtime.ops.thread.list({ documentId: ids.ideas });
  expect(threads.threads.map((t) => t.body)).toEqual(["Check this"]);
  expect((await createFileVersionStore(versionFiles).list(ids.ideas)).length).toBeGreaterThan(0);
  expect(await vault.store.layouts.load(LAYOUT)).toEqual({ windows: [{ id: "main" }] });
  const favorites = await vault.store.ports.db.read((tx) => tx.favorites!.list(WORKSPACE));
  expect(favorites.map((f) => f.documentId)).toEqual([ids.plan]);

  // The trash works as the bridge's own: restoring puts the page back with its child.
  await vault.runtime.ops.doc.restore({ id: ids.old });
  await vault.bridge.idle();
  expect(files.snapshot()["Old/Older.md"]).toContain("older");

  // A new index of the same folder is the same workspace.
  const before = await workspaceOf(vault);
  await vault.close();
  const again = await openFolder(files, versionFiles);
  expect(await workspaceOf(again)).toEqual(before);
});

test("a folder that lost something is not taken for the workspace", async () => {
  const { db, blob } = await databaseWorkspace();
  const source = { store: db, blob, workspaceId: WORKSPACE };
  const files = memoryVaultFiles();
  const versionFiles = memoryVaultFiles();
  await writeFolderFrom(source, files, versionFiles);
  await files.remove("Ideas.md");
  const vault = await openFolder(files, versionFiles);
  await expect(finishFolderFrom(source, vault)).rejects.toBeInstanceOf(FolderMismatchError);
});
