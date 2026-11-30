// `.lydie/attachments.json` and `.lydie/workspace.json` travel with a shared vault, so the paths in
// them are untrusted: no attachment read, write or delete may reach a file outside the vault.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { addAttachment, collectBlobs } from "@lydie/runtime";

import { sha256 } from "./hash.ts";
import { cleanup, openTestVault, tempDir, writeFixture } from "./test-utils.ts";

afterEach(cleanup);

const WS = "01900000-0000-7000-8000-000000000001";
const ATT = "01900000-0000-7000-8000-0000000000a1";
const SECRET = "-----BEGIN OPENSSH PRIVATE KEY-----\n";

// A vault next to a secret file, with an attachment record whose `path` is `path`.
function setup(path: (outside: string) => string) {
  const base = tempDir();
  const outside = join(base, "outside");
  mkdirSync(outside);
  const secret = join(outside, "id_ed25519");
  writeFileSync(secret, SECRET);
  const folder = join(base, "vault");
  mkdirSync(folder);
  writeFixture(folder, "Note.md", "hi\n");
  writeFixture(folder, ".lydie/workspace.json", JSON.stringify({ version: 1, workspaceId: WS }));
  const now = "2026-01-01T00:00:00.000Z";
  const record = {
    path: path(outside),
    workspaceId: WS,
    documentId: null,
    filename: "id_ed25519",
    contentType: "application/octet-stream",
    size: SECRET.length,
    sha256: sha256(SECRET),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
  };
  writeFixture(folder, ".lydie/attachments.json", JSON.stringify({ [ATT]: record }));
  return { folder, secret };
}

async function purge(vault: Awaited<ReturnType<typeof openTestVault>>) {
  await vault.runtime.ops.attachment.delete({ id: ATT }).catch(() => {});
  await vault.runtime.ops.attachment.purge({ id: ATT }).catch(() => {});
  await vault.bridge.idle();
  // Purging only releases the bytes; the collector deletes them.
  await collectBlobs(
    { db: vault.store.ports.db, blob: vault.blob },
    { now: Date.now() + 3_600_000 },
  );
  await vault.bridge.idle();
}

describe("attachment paths from the vault's metadata", () => {
  for (const [name, path] of [
    ["a relative path with ..", () => "../outside/id_ed25519"],
    ["an absolute path", (outside: string) => join(outside, "id_ed25519")],
    ["a path that leaves and re-enters", () => "attachments/../../outside/id_ed25519"],
  ] as const) {
    test(`${name} is not read`, async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const vault = await openTestVault(setup(path).folder);
      expect(await vault.blob.get(sha256(SECRET))).toBeNull();
      expect(await vault.blob.has!(sha256(SECRET))).toBe(false);
      expect(warn.mock.calls.some(([m]) => String(m).includes("attachments.json"))).toBe(true);
      warn.mockRestore();
    });

    test(`${name} is not deleted`, async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const { folder, secret } = setup(path);
      await purge(await openTestVault(folder));
      expect(readFileSync(secret, "utf8")).toBe(SECRET);
      warn.mockRestore();
    });
  }

  test("a symlink inside the vault pointing out is not read, and only the link is deleted", async () => {
    const { folder, secret } = setup(() => "attachments/key.png");
    mkdirSync(join(folder, "attachments"));
    symlinkSync(secret, join(folder, "attachments", "key.png"));
    const vault = await openTestVault(folder);
    expect(await vault.blob.get(sha256(SECRET))).toBeNull();
    await purge(vault);
    expect(readFileSync(secret, "utf8")).toBe(SECRET);
  });

  test("a symlinked folder inside the vault pointing out is neither read nor deleted", async () => {
    const { folder, secret } = setup(() => "attachments/key");
    symlinkSync(join(secret, ".."), join(folder, "attachments"));
    writeFileSync(join(folder, "..", "outside", "key"), SECRET);
    const vault = await openTestVault(folder);
    expect(await vault.blob.get(sha256(SECRET))).toBeNull();
    await purge(vault);
    expect(existsSync(join(folder, "..", "outside", "key"))).toBe(true);
  });

  test("an attachments folder outside the vault is not written to", async () => {
    const base = tempDir();
    const folder = join(base, "vault");
    mkdirSync(folder);
    writeFixture(
      folder,
      ".lydie/workspace.json",
      JSON.stringify({ version: 1, workspaceId: WS, attachmentsFolder: "../outside" }),
    );
    const vault = await openTestVault(folder);
    await addAttachment(vault.runtime, vault.blob, {
      workspaceId: WS,
      documentId: null,
      filename: "photo.png",
      contentType: "image/png",
      data: new TextEncoder().encode("PNGDATA"),
    });
    await vault.bridge.idle();
    expect(existsSync(join(base, "outside"))).toBe(false);
    expect(readFileSync(join(folder, "attachments", "photo.png"), "utf8")).toBe("PNGDATA");
  });

  test("a symlinked attachments folder pointing out is not written to", async () => {
    const base = tempDir();
    const folder = join(base, "vault");
    mkdirSync(join(base, "outside"), { recursive: true });
    mkdirSync(folder);
    symlinkSync(join(base, "outside"), join(folder, "attachments"));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const vault = await openTestVault(folder);
    await addAttachment(vault.runtime, vault.blob, {
      workspaceId: vault.workspaceId,
      documentId: null,
      filename: "photo.png",
      contentType: "image/png",
      data: new TextEncoder().encode("PNGDATA"),
    });
    await vault.bridge.idle();
    warn.mockRestore();
    expect(readdirSync(join(base, "outside"))).toEqual([]);
    // The bytes stay staged and still read.
    const [only] = (await vault.runtime.ops.attachment.list({ workspaceId: vault.workspaceId }))
      .attachments;
    expect(new TextDecoder().decode((await vault.blob.get(only!.sha256))!)).toBe("PNGDATA");
  });

  test("an attachment inside the vault still reads and purges", async () => {
    const { folder } = setup(() => "attachments/key.png");
    writeFixture(folder, "attachments/key.png", SECRET);
    const vault = await openTestVault(folder);
    expect(new TextDecoder().decode((await vault.blob.get(sha256(SECRET)))!)).toBe(SECRET);
    await purge(vault);
    expect(existsSync(join(folder, "attachments", "key.png"))).toBe(false);
  });
});
