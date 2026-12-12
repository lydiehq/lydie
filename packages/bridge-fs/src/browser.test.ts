// The browser entry: a vault on directory handles (a fake of OPFS), opened with `openVaultWith` as
// the web app opens it, with no Node wiring.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { addAttachment } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";

import { handleVaultFiles, memoryVaultFiles, openVaultWith } from "./browser.ts";
import type { Vault, VaultFiles } from "./browser.ts";
import { fakeDirectoryHandle } from "./fake-handles.ts";
import { cleanup, tempDir, workspaceOf } from "./test-utils.ts";

const opened: Vault[] = [];
afterEach(async () => {
  for (const vault of opened.splice(0)) await vault.close();
  await cleanup();
});

const WORKSPACE = "0194c2a0-0000-7000-8000-00000000abcd";

async function open(files: VaultFiles, versionFiles: VaultFiles, databasePath?: string) {
  const path = databasePath ?? join(tempDir("lydie-db-"), "index.sqlite");
  const vault = await openVaultWith({
    folder: "My notes",
    files,
    databasePath: path,
    openStore: () => openNodeStore({ path }),
    versionFiles,
    workspaceId: WORKSPACE,
    gettingStarted: "browser",
    watch: true,
  });
  opened.push(vault);
  return vault;
}

describe.each([true, false])("on handles (move: %p)", (move) => {
  test("a new folder gets the workspace id and the Getting started page as files", async () => {
    const root = fakeDirectoryHandle({ move });
    const vault = await open(handleVaultFiles(root), memoryVaultFiles());
    expect(vault.workspaceId).toBe(WORKSPACE);
    expect(vault.gettingStartedId).not.toBeNull();
    const files = root.snapshot();
    expect(JSON.parse(files[".lydie/workspace.json"]!).workspaceId).toBe(WORKSPACE);
    expect(Object.keys(files).some((p) => p.endsWith(".md"))).toBe(true);
  });

  test("operations land as files, and a new index of the folder is the same workspace", async () => {
    const root = fakeDirectoryHandle({ move });
    const versions = memoryVaultFiles();
    const vault = await open(handleVaultFiles(root), versions);
    const ops = vault.runtime.ops;
    const ws = vault.workspaceId;
    const projects = await ops.doc.create({ workspaceId: ws, title: "Projects" });
    const plan = await ops.doc.create({
      workspaceId: ws,
      parentId: projects.id,
      title: "Plan",
      markdown: "See [[Ideas]].\n",
    });
    const ideas = await ops.doc.create({ workspaceId: ws, title: "Ideas", markdown: "- one\n" });
    await ops.doc.update({ id: ideas.id, title: "Thoughts" });
    await ops.doc.updateBody({ id: plan.id, markdown: "See [[Thoughts]] today.\n" });
    const gone = await ops.doc.create({ workspaceId: ws, title: "Gone", markdown: "bye\n" });
    await ops.doc.delete({ id: gone.id });
    await ops.doc.move({ id: projects.id, parentId: ideas.id });
    await addAttachment(vault.runtime, vault.blob, {
      workspaceId: ws,
      documentId: plan.id,
      filename: "photo.png",
      contentType: "image/png",
      data: new TextEncoder().encode("PNGDATA"),
    });
    await vault.bridge.idle();

    const files = root.snapshot();
    expect(files["Thoughts/Projects/Plan.md"]).toContain("See [[Thoughts]] today.");
    expect(files["Thoughts.md"]).toContain("- one");
    expect(files[".trash/Gone.md"]).toContain("bye");
    expect(files["attachments/photo.png"]).toBe("PNGDATA");
    expect(Object.keys(files).filter((p) => p.includes(".lydie-tmp-"))).toEqual([]);
    // Snapshots go where the host keeps them, not into the folder.
    expect(Object.keys(versions.snapshot()).some((p) => p.startsWith(plan.id))).toBe(true);

    const before = await workspaceOf(vault);
    await vault.close();
    const again = await open(handleVaultFiles(root), versions);
    expect(await workspaceOf(again)).toEqual(before);
  });
});
