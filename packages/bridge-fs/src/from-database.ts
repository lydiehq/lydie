import { fileNameFor, titleOf } from "@lydie/contract";
import type { DatabaseDefinition, Document } from "@lydie/contract";
// A workspace that lived only in a database (the browser's, before its workspace was a folder),
// written out as a folder the bridge then indexes, keeping every document id. `writeFolderFrom`
// writes the folder and the snapshots; `finishFolderFrom` runs once a vault has indexed it: it
// carries over what the folder does not hold (favorites, threads, window layouts) and checks that the
// vault's documents are the database's. Run again from an empty folder after an interruption.
import { planFolder } from "@lydie/contract/files";
import { exportWorkspace } from "@lydie/runtime";
import type { Blob, DbRead } from "@lydie/runtime";
import type { Store } from "@lydie/store";

import type { VaultFiles } from "./files.ts";
import type { TrashRecord } from "./meta.ts";
import type { Vault } from "./open-vault.ts";
import { META_DIR, TRASH_DIR } from "./paths.ts";
import { createFileVersionStore } from "./version-store.ts";

export type DatabaseWorkspace = { store: Store; blob?: Blob | null; workspaceId: string };

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function readJson(files: VaultFiles, path: string): Promise<Record<string, unknown>> {
  const text = await files.readText(path);
  return text === null ? {} : (JSON.parse(text) as Record<string, unknown>);
}

async function writeEntry(files: VaultFiles, path: string, data: string | Uint8Array) {
  if (path.endsWith("/")) await files.mkdir(path.slice(0, -1));
  else await files.write(path, data);
}

// The trash as the bridge keeps it: each trashed subtree under `.trash/` (its roots at the top),
// with `.lydie/trash.json` naming every document in it. Trashed documents are written whole, as
// the bridge's own `.trash/` holds them, so they keep ids, titles and properties.
async function writeTrash(source: DatabaseWorkspace, files: VaultFiles): Promise<void> {
  const read = <T>(fn: (tx: DbRead) => Promise<T>) => source.store.ports.db.read(fn);
  const { trashed, databases } = await read(async (tx) => {
    const all = await tx.docs.tree(source.workspaceId, { includeDeleted: true });
    const trashed: Document[] = all
      .filter((d) => d.deletedAt)
      .map(({ depth: _depth, ...doc }) => doc);
    const ids = new Set(trashed.map((d) => d.id));
    const databases: DatabaseDefinition[] = [];
    for (const database of (await tx.databases?.list(source.workspaceId, {
      includeDeleted: true,
    })) ?? []) {
      if (!ids.has(database.id)) continue;
      const [properties, views] = await Promise.all([
        tx.databases!.properties(database.id),
        tx.databases!.views(database.id),
      ]);
      databases.push({ database, properties, views });
    }
    return { trashed, databases };
  });
  if (!trashed.length) return;
  const byId = new Map(trashed.map((d) => [d.id, d]));
  // A root is the topmost document deleted together with it, as the bridge trashes them.
  const isRoot = (doc: Document) => {
    const parent = doc.parentId ? byId.get(doc.parentId) : undefined;
    return !parent || parent.deletedAt !== doc.deletedAt;
  };
  const plan = planFolder({
    workspaceId: source.workspaceId,
    documents: trashed.map((doc) => ({
      ...doc,
      parentId: isRoot(doc) ? null : doc.parentId,
      deletedAt: null,
    })),
    databases,
    attachments: [],
  });
  const trash: Record<string, TrashRecord> = {};
  for (const doc of trashed) {
    const key = plan.keyOf(doc.id);
    if (key === null) continue;
    trash[doc.id] = {
      key: `${TRASH_DIR}/${key}`,
      title: doc.title,
      deletedAt: doc.deletedAt!,
      ...(isRoot(doc) ? { parentId: doc.parentId, sortKey: doc.sortKey } : {}),
    };
  }
  for (const entry of plan.entries) {
    const path = `${TRASH_DIR}/${entry.path}`;
    switch (entry.kind) {
      case "note": {
        const body = await read((tx) => tx.bodies.get(entry.documentId));
        const markdown = body?.markdown ?? "";
        if (!entry.optional || markdown !== "") await files.write(path, entry.head + markdown);
        break;
      }
      case "text":
        await files.write(path, entry.text);
        break;
      case "folder":
        await files.mkdir(path);
        break;
      case "attachment":
        break;
    }
  }
  // The trash's ids and manual order join the live ones', under their `.trash/` keys.
  for (const file of plan.meta()) {
    const name = file.path.slice(META_DIR.length + 1);
    if (name !== "ids.json" && name !== "order.json") continue;
    const own = JSON.parse(file.text) as Record<string, unknown>;
    const merged = await readJson(files, file.path);
    for (const [key, value] of Object.entries(own)) merged[`${TRASH_DIR}/${key}`] = value;
    await files.write(file.path, json(merged));
  }
  await files.write(`${META_DIR}/trash.json`, json(trash));
}

// `files` must be empty. `versionFiles`: where the vault will keep snapshots.
export async function writeFolderFrom(
  source: DatabaseWorkspace,
  files: VaultFiles,
  versionFiles: VaultFiles,
): Promise<void> {
  const exportSource = {
    read: <T>(fn: (tx: DbRead) => Promise<T>) => source.store.ports.db.read(fn),
    blob: source.blob ?? undefined,
  };
  for await (const entry of exportWorkspace(exportSource, source.workspaceId)) {
    await writeEntry(files, entry.path, entry.data);
  }
  await writeTrash(source, files);

  const ids = await source.store.ports.db.read(async (tx) =>
    (await tx.docs.tree(source.workspaceId, { includeDeleted: true })).map((d) => d.id),
  );
  const versions = createFileVersionStore(versionFiles);
  for (const id of ids) {
    const records = await source.store.versions.list(id);
    if (!records.length) continue;
    const contents: Record<string, string> = {};
    for (const record of records) {
      const text = await source.store.versions.read(id, record.id);
      if (text !== null) contents[record.id] = text;
    }
    await versions.save(
      id,
      records.filter((r) => Object.hasOwn(contents, r.id)),
      contents,
    );
  }
  await versions.flush();
}

export class FolderMismatchError extends Error {
  constructor(readonly differences: readonly string[]) {
    super(
      `The folder does not hold the workspace: ${differences.slice(0, 5).join("; ")}${
        differences.length > 5 ? ` (and ${differences.length - 5} more)` : ""
      }`,
    );
    this.name = "FolderMismatchError";
  }
}

type Shape = {
  id: string;
  parentId: string | null;
  title: string;
  deleted: boolean;
  properties: string;
  body: string;
};

async function shapeOf(store: Store, workspaceId: string): Promise<Shape[]> {
  const tree = await store.listTree(workspaceId, { includeDeleted: true });
  const out: Shape[] = [];
  for (const entry of tree) {
    const full = await store.getDoc(entry.id, { includeBody: true });
    out.push({
      id: entry.id,
      // A trashed document's place is where it goes back to; its children keep theirs.
      parentId: entry.parentId,
      title: entry.title,
      deleted: entry.deletedAt !== null,
      properties: JSON.stringify(entry.properties),
      body: full?.body?.markdown ?? "",
    });
  }
  return out;
}

// What the folder does not hold, copied from the database: favorites, threads, and the window
// layouts named by `layouts`. Then the vault's documents are compared with the database's (ids, places, titles,
// properties, bodies, order of live siblings); a difference throws `FolderMismatchError`.
export async function finishFolderFrom(
  source: DatabaseWorkspace,
  vault: Vault,
  options: { layouts?: readonly string[] } = {},
): Promise<void> {
  await vault.bridge.idle();
  const before = await shapeOf(source.store, source.workspaceId);
  const after = await shapeOf(vault.store, vault.workspaceId);
  const differences: string[] = [];
  const found = new Map(after.map((s) => [s.id, s]));
  for (const doc of before) {
    const now = found.get(doc.id);
    if (!now) {
      differences.push(`${doc.title} (${doc.id}) is missing`);
      continue;
    }
    // A title a file cannot hold, or one a sibling has, becomes the file's name (the folder format).
    const title = titleOf(fileNameFor(doc.title));
    if (now.title !== title && !now.title.match(new RegExp(`^${literal(title)} \\d+$`))) {
      differences.push(`${doc.title} (${doc.id}): title differs`);
    }
    for (const field of ["parentId", "deleted", "properties", "body"] as const) {
      if (now[field] !== doc[field]) differences.push(`${doc.title} (${doc.id}): ${field} differs`);
    }
  }
  if (vault.workspaceId !== source.workspaceId) differences.push("the workspace id differs");
  const live = (shapes: Shape[]) =>
    shapes
      .filter((s) => !s.deleted)
      .map((s) => s.id)
      .join();
  if (!differences.length && live(before) !== live(after)) differences.push("the order differs");
  if (differences.length) throw new FolderMismatchError(differences);

  const favorites = await source.store.ports.db.read(
    async (tx) => (await tx.favorites?.list(source.workspaceId)) ?? [],
  );
  if (favorites.length) {
    await vault.store.ports.db.write(async (tx) => {
      for (const favorite of favorites) {
        if (!(await tx.favorites?.get(favorite.documentId))) await tx.favorites?.insert(favorite);
      }
    });
  }
  const threads = await source.store.ports.db.read(async (tx) => {
    const rows = [];
    for (const doc of before)
      rows.push(...((await tx.threads?.list(doc.id, { includeDeleted: true })) ?? []));
    return rows;
  });
  if (threads.length) {
    await vault.store.ports.db.write(async (tx) => {
      for (const row of threads) {
        if (!(await tx.threads?.get(row.id))) await tx.threads?.insert(row);
      }
    });
  }
  for (const key of options.layouts ?? []) {
    const layout = await source.store.layouts.load(key);
    if (layout !== null) await vault.store.layouts.save(key, layout);
  }
}
