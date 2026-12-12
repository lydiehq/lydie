// The folder format's example folders (packages/contract/examples/folder-format, described on
// developers.lydie.co/folder-format) against the bridge and the workspace export: each opens, is
// not rewritten by opening, and exports as itself.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import type { DatabaseDefinition } from "@lydie/contract";
import { isUuid } from "@lydie/contract";
import { exportWorkspace } from "@lydie/runtime";

import { deriveId } from "./ids.ts";
import { cleanup, openTestVault, tempDir, workspaceOf, writeFixture } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const EXAMPLES = join(import.meta.dir, "../../contract/examples/folder-format");

// Every file (path → bytes) and every folder (path + "/") under `root`.
function tree(root: string): Map<string, Buffer | null> {
  const out = new Map<string, Buffer | null>();
  const walk = (dir: string) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, d.name);
      const rel = relative(root, path).split(sep).join("/");
      if (d.isDirectory()) {
        out.set(`${rel}/`, null);
        walk(path);
      } else if (d.isFile()) out.set(rel, readFileSync(path));
    }
  };
  walk(root);
  return out;
}

function changes(before: Map<string, Buffer | null>, after: Map<string, Buffer | null>) {
  const out: string[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(path);
    const b = after.get(path);
    if (a === undefined) out.push(`+ ${path}`);
    else if (b === undefined) out.push(`- ${path}`);
    else if (a !== null && b !== null && !a.equals(b)) out.push(`~ ${path}`);
  }
  return out.sort();
}

async function openCopy(name: string): Promise<{ folder: string; vault: Vault }> {
  const folder = join(tempDir(), name);
  cpSync(join(EXAMPLES, name), folder, { recursive: true });
  const vault = await openTestVault(folder);
  await vault.bridge.idle();
  return { folder, vault };
}

async function exported(vault: Vault): Promise<Map<string, Buffer | null>> {
  const out = new Map<string, Buffer | null>();
  const source = { read: vault.store.ports.db.read.bind(vault.store.ports.db), blob: vault.blob };
  for await (const e of exportWorkspace(source, vault.workspaceId)) {
    out.set(e.path, e.path.endsWith("/") ? null : Buffer.from(e.data));
  }
  return out;
}

async function definitions(vault: Vault) {
  const { databases } = await vault.runtime.ops.database.list({ workspaceId: vault.workspaceId });
  const out = [];
  for (const { id } of databases) {
    const def = (await vault.runtime.ops.database.get({ id })) as DatabaseDefinition;
    out.push({
      id,
      config: def.database.config,
      properties: def.properties.map(({ id, name, type, key, config }) => ({
        id,
        name,
        type,
        key,
        config,
      })),
      views: def.views.map(({ id, name, type, config }) => ({ id, name, type, config })),
    });
  }
  return out;
}

async function reopen(files: Map<string, Buffer | null>): Promise<Vault> {
  const copy = join(tempDir(), "export");
  for (const [path, data] of files) writeFixture(copy, path, data ?? "");
  const vault = await openTestVault(copy);
  await vault.bridge.idle();
  return vault;
}

// What an export leaves out of a folder: the trash.
const notExported = (path: string) =>
  path === ".trash/" || path.startsWith(".trash/") || path === ".lydie/trash.json";

describe("folder format examples", () => {
  test("derived ids match the spec's test vector", () => {
    const workspaceId = "01938000-0000-7000-8000-000000000001";
    expect(deriveId(workspaceId, "Notes/Idea")).toBe("d51a7c42-7779-cdb4-a6ba-e52cdce5e1d6");
    expect(deriveId(workspaceId, "Notes/Idea", 1)).toBe("3ef08637-a10a-ff5b-4302-2f2524a45958");
  });

  for (const name of ["minimal", "everything"]) {
    test(`${name}: opening writes nothing, and the export is the folder`, async () => {
      const before = tree(join(EXAMPLES, name));
      const { folder, vault } = await openCopy(name);
      expect(changes(before, tree(folder))).toEqual([]);

      const files = await exported(vault);
      const expected = new Map([...before].filter(([path]) => !notExported(path)));
      // Folders are implied by their files; an export lists only empty ones (a database without
      // rows), so compare files.
      const filesOnly = (m: Map<string, Buffer | null>) =>
        new Map([...m].filter(([path]) => !path.endsWith("/")));
      expect(changes(filesOnly(expected), filesOnly(files))).toEqual([]);

      const copy = await reopen(files);
      expect(copy.workspaceId).toBe(vault.workspaceId);
      const live = (await workspaceOf(vault)).filter((d) => !d.deleted);
      expect(await workspaceOf(copy)).toEqual(live);
      expect(await definitions(copy)).toEqual(await definitions(vault));
    });
  }

  test("everything: what the folder holds", async () => {
    const { vault } = await openCopy("everything");
    const docs = await workspaceOf(vault);
    const byTitle = new Map(docs.map((d) => [d.title, d]));
    expect(
      docs.filter((d) => d.depth === 1 && d.parentId === byTitle.get("Projects")!.id),
    ).toMatchObject([{ title: "Launch plan" }, { title: "Archive" }]);
    expect(byTitle.get("What- A-B test")).toBeDefined();
    expect(byTitle.get("Old idea")).toMatchObject({ deleted: true });
    expect(byTitle.get("Tasks")!.body).toBeNull();
    expect(byTitle.get("Read Dune")!.properties).toEqual({
      Status: "Todo",
      Due: "2026-12-24",
      Book: [byTitle.get("Dune")!.id],
    });
    const { attachments } = await vault.runtime.ops.attachment.list({
      workspaceId: vault.workspaceId,
    });
    expect(attachments.map((a) => [a.filename, a.documentId])).toEqual([
      ["diagram.png", byTitle.get("Launch plan")!.id],
    ]);
  });

  test("obsidian-vault: first open writes only .lydie/workspace.json", async () => {
    const before = tree(join(EXAMPLES, "obsidian-vault"));
    const { folder, vault } = await openCopy("obsidian-vault");
    const after = tree(folder);
    expect(changes(before, after)).toEqual(["+ .lydie/", "+ .lydie/workspace.json"]);
    const config = JSON.parse(after.get(".lydie/workspace.json")!.toString("utf8"));
    expect(Object.keys(config)).toEqual(["version", "workspaceId"]);
    expect(config.version).toBe(1);
    expect(isUuid(config.workspaceId)).toBe(true);

    const docs = await workspaceOf(vault);
    const byTitle = new Map(docs.map((d) => [d.title, d]));
    expect(byTitle.get("Daily")!.body).toBeNull();
    expect(byTitle.get("Welcome")!.properties).toEqual({ tags: ["start"], aliases: ["Home"] });
    expect(await definitions(vault)).toMatchObject([{ id: byTitle.get("Reading")!.id }]);
  });

  test("obsidian-vault: the export opens as the same workspace", async () => {
    const { vault } = await openCopy("obsidian-vault");
    const files = await exported(vault);
    // Every note gets its id in the frontmatter.
    const welcome = files.get("Welcome.md")!.toString("utf8");
    const id = (await workspaceOf(vault)).find((d) => d.title === "Welcome")!.id;
    expect(welcome).toStartWith(`---\nid: ${id}\n`);

    const copy = await reopen(files);
    expect(copy.workspaceId).toBe(vault.workspaceId);
    // A folder without a note is exported with a note of its own, so its body is empty, not null.
    const original = (await workspaceOf(vault)).map((d) =>
      d.title === "Daily" ? { ...d, body: "" } : d,
    );
    expect(await workspaceOf(copy)).toEqual(original);
    expect(await definitions(copy)).toEqual(await definitions(vault));
  });
});
