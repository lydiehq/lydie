// What a closed vault still holds. On Windows a file or folder with an open handle cannot be
// deleted or moved, so `close()` must have let go of everything when it resolves: the database, the
// watcher, version history, git. Elsewhere an open file can be deleted, so the tests prove nothing
// there and run on Windows only.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { gitAvailable } from "./git-versions.ts";
import { cleanup, fixtureVault, openTestVault, tempDir } from "./test-utils.ts";
import type { OpenVaultOptions, Vault } from "./vault.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";

afterEach(cleanup);

const onWindows = test.skipIf(process.platform !== "win32");

// Deletes `root` at once, without retries. Returns what could not be deleted, and why.
function held(root: string): string[] {
  const out: string[] = [];
  const attempt = (path: string, remove: (path: string) => void) => {
    try {
      remove(path);
    } catch (error) {
      out.push(`${(error as NodeJS.ErrnoException).code} ${relative(root, path) || "."}`);
    }
  };
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else attempt(path, unlinkSync);
    }
    attempt(dir, rmdirSync);
  };
  walk(root);
  return out;
}

async function work(vault: Vault): Promise<void> {
  const { workspaceId, runtime } = vault;
  for (let i = 0; i < 20; i++) {
    const { id } = await runtime.ops.doc.create({
      workspaceId,
      title: `New ${i}`,
      markdown: "a\n",
    });
    await runtime.ops.doc.updateBody({ id, markdown: "b\n" });
  }
}

async function heldAfter(
  options: Partial<OpenVaultOptions>,
  use: (vault: Vault, folder: string) => Promise<void>,
): Promise<string[]> {
  const folder = fixtureVault({ "A.md": "a\n", "Folder/B.md": "b\n" });
  const dataDir = tempDir("lydie-db-");
  const vault = await openTestVault(folder, {
    databasePath: join(dataDir, "workspace.sqlite"),
    ...options,
  });
  await use(vault, folder);
  await vault.close();
  return [...held(dataDir).map((x) => `database ${x}`), ...held(folder).map((x) => `folder ${x}`)];
}

// What the tests below look for can be seen: without it they would pass whatever `close()` does.
onWindows("an open vault holds its database", async () => {
  const dataDir = tempDir("lydie-db-");
  const vault = await openTestVault(fixtureVault({ "A.md": "a\n" }), {
    databasePath: join(dataDir, "workspace.sqlite"),
  });
  expect(held(dataDir)).toContain("EBUSY workspace.sqlite");
  await vault.close();
});

onWindows("the database and snapshots are free once the vault is closed", async () => {
  expect(await heldAfter({}, work)).toEqual([]);
});

onWindows("a vault closed right after opening holds nothing", async () => {
  expect(await heldAfter({ watch: true, indexInBackground: true }, async () => {})).toEqual([]);
});

onWindows("a watched folder is free once the vault is closed", async () => {
  const use = async (vault: Vault, folder: string) => {
    await work(vault);
    writeFileSync(join(folder, "Outside.md"), "by another program\n");
  };
  expect(await heldAfter({ watch: true }, use)).toEqual([]);
});

test.skipIf(process.platform !== "win32" || !(await gitAvailable()))(
  "git has finished once the vault is closed",
  async () => {
    const use = async (vault: Vault) => {
      await vault.setSettings({ versionHistory: "git" });
      await work(vault);
    };
    expect(await heldAfter({ watch: true }, use)).toEqual([]);
  },
);
