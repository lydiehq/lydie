import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { cleanup, fixtureVault, tempDir } from "./test-utils.ts";
import { databasePathFor, openVault } from "./vault.ts";
import type { Vault } from "./vault.ts";

let home = "";
beforeEach(() => void (home = tempDir("lydie-home-")));
afterEach(cleanup);

const dirs = () => ({ dataDir: join(home, "cache"), keptDir: join(home, "kept") });
const open = (folder: string) => openVault({ folder, watch: false, ...dirs() });

// Every version, newest first: its id and its text.
async function history(vault: Vault): Promise<[id: string, text: string][]> {
  const { id } = (await vault.store.listTree(vault.workspaceId))[0]!;
  const { versions } = await vault.runtime.ops.doc.listVersions({ id });
  const texts = versions.map(async (v): Promise<[string, string]> => [
    v.id,
    (await vault.runtime.ops.doc.getVersion({ id, versionId: v.id })).markdown,
  ]);
  return Promise.all(texts);
}

async function edit(folder: string, markdown: string): Promise<[string, string][]> {
  const vault = await open(folder);
  const { id } = (await vault.store.listTree(vault.workspaceId))[0]!;
  await vault.runtime.ops.doc.updateBody({ id, markdown });
  const versions = await history(vault);
  await vault.close();
  return versions;
}

const texts = (versions: [string, string][]) => new Set(versions.map(([, text]) => text));

// Where an older version kept it: beside the database.
function putBack(folder: string): string {
  const old = databasePathFor(folder, dirs().dataDir).replace(/\.sqlite$/, ".versions");
  const name = old.slice(dirname(old).length + 1);
  renameSync(join(dirs().keptDir, "workspaces", name), old);
  return old;
}

test("version history outlives the system's cache folder", async () => {
  const folder = fixtureVault({ "Note.md": "first\n" });
  const written = await edit(folder, "second\n");
  expect(texts(written)).toEqual(new Set(["first\n", "second\n"]));
  rmSync(dirs().dataDir, { recursive: true });
  const vault = await open(folder);
  expect(await history(vault)).toEqual(written);
  await vault.close();
});

test("history an older version left in the cache folder comes along", async () => {
  const folder = fixtureVault({ "Note.md": "first\n" });
  const written = await edit(folder, "second\n");
  const old = putBack(folder);
  const vault = await open(folder);
  expect(await history(vault)).toEqual(written);
  await vault.close();
  expect(existsSync(old)).toBe(false);
});

test("history in both places becomes one", async () => {
  const folder = fixtureVault({ "Note.md": "first\n" });
  const older = await edit(folder, "second\n");
  const old = putBack(folder);
  const aside = `${old}.aside`;
  renameSync(old, aside);
  const newer = await edit(folder, "third\n");
  renameSync(aside, old);
  const vault = await open(folder);
  expect(await history(vault)).toEqual([...newer, ...older]);
  await vault.close();
  expect(texts(older)).toEqual(new Set(["first\n", "second\n"]));
  expect(texts(newer)).toContain("third\n");
  expect(existsSync(old)).toBe(false);
  const workspaces = join(dirs().keptDir, "workspaces");
  expect(readdirSync(workspaces, { recursive: true }).filter((n) => /tmp/.test(`${n}`))).toEqual(
    [],
  );
});
