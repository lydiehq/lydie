import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { createClipperApp, folderId, shortPath, VAULT_IDLE_MS } from "./clipper-app.ts";
import { handleMessage } from "./clipper-server.ts";
import { VaultManager } from "./vaults.ts";

const dirs: string[] = [];
let manager: VaultManager | null = null;
afterEach(async () => {
  await manager?.closeAll();
  manager = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(options: { locked?: boolean; open?: string[] } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-clipper-app-")));
  dirs.push(base);
  const notes = join(base, "Notes");
  const work = join(base, "Work");
  for (const folder of [notes, work]) {
    mkdirSync(folder);
    writeFileSync(join(folder, "Hello.md"), "hello\n");
  }
  manager = new VaultManager({ dataDir: join(base, "user-data") });
  const vaults = manager;
  const timers: { fn: () => void; ms: number }[] = [];
  const shown: string[] = [];
  const app = createClipperApp({
    version: "2.0.0",
    home: base,
    locked: () => options.locked ?? false,
    openFolders: () => options.open ?? [work],
    recentFolders: () => [
      { id: work, name: "Work" },
      { id: notes, name: "Notes" },
      { id: join(base, "Deleted"), name: "Deleted" },
    ],
    isDirectory: (path) => existsSync(path),
    acquire: async (folder, holder) => {
      const host = await vaults.acquire(folder, holder);
      return {
        workspaceId: host.vault.workspaceId,
        runtime: host.vault.runtime,
        blob: host.vault.blob,
      };
    },
    release: (holder) => vaults.release(holder),
    show: async (folder) => void shown.push(folder),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return {};
    },
    clearTimer: () => {},
  });
  return { app, base, notes, work, timers, shown };
}

test("open folders first, then recent ones that still exist", async () => {
  const { app, work, notes } = setup();
  expect(await app.folders()).toEqual([
    { id: folderId(work), name: "Work", path: `~${sep}Work`, open: true },
    { id: folderId(notes), name: "Notes", path: `~${sep}Notes`, open: false },
  ]);
});

test("a clip becomes a page in the folder's inbox, by the web clipper", async () => {
  const { app, notes, timers } = setup();
  const response = await handleMessage(
    app,
    JSON.stringify({
      id: 1,
      type: "capture",
      folderId: folderId(notes),
      capture: {
        title: "A long read",
        markdown: "The body of the article.\n",
        url: "https://example.com/read?id=1",
        type: "article",
        properties: { Site: "Example", Author: "Sam" },
      },
    }),
  );
  expect(response).toMatchObject({
    id: 1,
    ok: true,
    result: { title: "A long read", inbox: "Inbox", folder: { name: "Notes" } },
  });
  const file = join(notes, "Inbox", "A long read.md");
  // The bridge writes after the operation commits.
  for (let i = 0; i < 100 && !existsSync(file); i++) await Bun.sleep(20);
  const text = readFileSync(file, "utf8");
  expect(text).toContain("Link: https://example.com/read?id=1");
  expect(text).toContain("Type: article");
  expect(text).toContain("Site: Example");
  expect(text).toContain("Author: Sam");
  expect(text).toContain("The body of the article.");
  expect(readdirSync(notes).sort()).toEqual([".lydie", "Hello.md", "Inbox"]);

  // Recorded as the web clipper, not as the person.
  const host = await manager!.acquire(notes, "check");
  const id = (response as { result: { documentId: string } }).result.documentId;
  const activity = await host.vault.runtime.ops.activity.list({
    workspaceId: host.vault.workspaceId,
    actors: ["agent:web-clipper:web-clipper:local"],
  });
  expect(activity.items.some((item) => JSON.stringify(item).includes(id))).toBe(true);

  // The vault stays open a while for the next clip, then is let go.
  expect(timers.at(-1)?.ms).toBe(VAULT_IDLE_MS);
  timers.at(-1)!.fn();
  await manager!.release("check");
  expect(manager!.open()).toEqual([]);
}, 20_000);

test("a clip lands in the inbox also when a collection takes its type", async () => {
  const { app, notes } = setup();
  const host = await manager!.acquire(notes, "check");
  const { ops } = host.vault.runtime;
  const { database } = await ops.database.create({
    workspaceId: host.vault.workspaceId,
    title: "Recipes",
  });
  await ops.database.update({ id: database.id, clips: [{ type: "recipe" }] });
  const save = (type: "recipe" | "article") =>
    app.capture(folderId(notes), {
      title: `A ${type}`,
      markdown: "Text\n",
      type,
      inbox: "Inbox",
      route: true,
    });
  // The clipper may only add to the inbox (inbox:write).
  for (const type of ["recipe", "article"] as const) {
    const saved = await save(type);
    expect(saved.inbox).toBe("Inbox");
    expect(saved.inboxId).not.toBe(database.id);
  }
  await manager!.release("check");
}, 20_000);

test("a clip's images are uploaded first and become its files", async () => {
  const { app, notes } = setup();
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const upload = (hash: string, contentType = "image/png") =>
    handleMessage(
      app,
      JSON.stringify({
        id: 3,
        type: "upload",
        folderId: folderId(notes),
        contentType,
        sha256: hash,
        base64: bytes.toString("base64"),
      }),
    );
  expect(await upload("0".repeat(64))).toMatchObject({ ok: false, error: { code: "bad-request" } });
  expect(await upload(sha256, "text/html")).toMatchObject({
    ok: false,
    error: { code: "bad-request" },
  });
  expect(await upload(sha256)).toEqual({ id: 3, ok: true, result: {} });

  const capture = (filename: string, hash: string) =>
    handleMessage(
      app,
      JSON.stringify({
        id: 4,
        type: "capture",
        folderId: folderId(notes),
        capture: {
          title: `Post ${filename}`,
          markdown: `![[${filename}]]\n\nA caption.\n`,
          type: "post",
          attachments: [{ filename, contentType: "image/png", size: bytes.length, sha256: hash }],
        },
      }),
    );
  expect(await capture("missing.png", "f".repeat(64))).toMatchObject({
    ok: false,
    error: { code: "bad-request" },
  });
  expect(await capture("sam-1.png", sha256)).toMatchObject({ ok: true });

  const host = await manager!.acquire(notes, "check");
  for (let i = 0; i < 100 && !(await host.vault.blob.has?.(sha256)); i++) await Bun.sleep(20);
  expect(await host.vault.blob.get(sha256)).toEqual(new Uint8Array(bytes));
  const files = await host.vault.runtime.ops.attachment.list({
    workspaceId: host.vault.workspaceId,
  });
  expect(files.attachments.map((f) => f.filename)).toEqual(["sam-1.png"]);
  await manager!.release("check");
}, 20_000);

test("a folder that is not open or recent cannot be named", async () => {
  const { app, base } = setup();
  const response = await handleMessage(
    app,
    JSON.stringify({
      id: 2,
      type: "capture",
      folderId: folderId(join(base, "Deleted")),
      capture: { markdown: "x" },
    }),
  );
  expect(response).toMatchObject({ ok: false, error: { code: "not-found" } });
  expect(manager!.open()).toEqual([]);
});

test("show opens the folder", async () => {
  const { app, notes, shown } = setup();
  await app.show(folderId(notes));
  expect(shown).toEqual([notes]);
});

test("the list kept for the relay leaves folders out while locked", () => {
  expect(setup({ locked: true }).app.cached()).toEqual({ locked: true, folders: [] });
  expect(
    setup({ open: [] })
      .app.cached()
      .folders.every((f) => !f.open),
  ).toBe(true);
});

test("paths under the home folder are shortened", () => {
  expect(shortPath("/Users/maya/Notes", "/Users/maya")).toBe("~/Notes");
  expect(shortPath("/Users/maya/Notes", "/Users/may")).toBe("/Users/maya/Notes");
  expect(shortPath("/Volumes/Disk/Notes", "/Users/maya")).toBe("/Volumes/Disk/Notes");
});
