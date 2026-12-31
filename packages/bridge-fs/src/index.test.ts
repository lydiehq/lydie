// Indexing a folder, incremental reopen, the rebuild rule (S4) and the no-op round trip.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { addAttachment } from "@lydie/runtime";

import {
  cleanup,
  fixtureVault,
  hashes,
  openTestVault,
  snapshot,
  tempDir,
  workspaceOf,
} from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const HELP_VAULT = join(import.meta.dirname, "../../markdown/.cache/obsidian-help");

async function idOf(vault: Vault, title: string): Promise<string> {
  const tree = await vault.store.listTree(vault.workspaceId, { includeDeleted: true });
  const found = tree.find((t) => t.title === title);
  if (!found) throw new Error(`No document "${title}"`);
  return found.id;
}

describe("index", () => {
  test("maps files and folders to documents, frontmatter to properties, bodies to the index", async () => {
    const folder = fixtureVault({
      "Home.md":
        "# Home\n\nSee [[Idea#Why|why]], ![[Idea#^blk]] and [md](Projects/Plan.md). #tag\n",
      "Projects/Plan.md": "---\nstatus: active\nnested: {a: 1}\n---\nThe plan ^p1\n",
      "Projects/Idea.md": "An idea ^blk\n\n## Why\n",
      "Empty folder/": "",
      ".obsidian/app.json": "{}",
      ".git/HEAD": "ref",
      "node_modules/x/README.md": "nope",
      "attachments/pic.png": "png",
      "attachments/notes.md": "not a document",
      "image.png": "png",
    });
    const vault = await openTestVault(folder);
    const ws = await workspaceOf(vault);
    expect(ws.map((d) => `${"  ".repeat(d.depth)}${d.title}`)).toEqual([
      "Empty folder",
      "Home",
      "Projects",
      "  Idea",
      "  Plan",
    ]);
    const plan = ws.find((d) => d.title === "Plan")!;
    expect(plan.properties).toEqual({ status: "active" });
    expect(plan.body).toBe("The plan ^p1\n");
    const idea = ws.find((d) => d.title === "Idea")!;
    const home = ws.find((d) => d.title === "Home")!;
    expect(home.links).toEqual(
      [
        `embed|wikilink|Idea|${idea.id}||blk|`,
        `link|markdown|Projects/Plan.md|${plan.id}|||`,
        `link|wikilink|Idea|${idea.id}|Why||`,
      ].sort(),
    );
    expect(ws.find((d) => d.title === "Projects")!.body).toBeNull();
    const blocks = await vault.store.ports.db.read((tx) => tx.blocks!.list(idea.id));
    expect(blocks).toMatchObject([{ blockId: "blk", type: "paragraph", text: "An idea" }]);
    expect((await vault.store.search(vault.workspaceId, "plan"))[0]?.id).toBe(plan.id);
  });

  test("reopening reads only what changed", async () => {
    const folder = fixtureVault({ "A.md": "a\n", "B.md": "b\n", "C.md": "c\n" });
    const databasePath = join(tempDir(), "db.sqlite");
    let vault = await openTestVault(folder, { databasePath });
    expect(vault.index.read).toBe(3);
    await vault.close();

    vault = await openTestVault(folder, { databasePath });
    expect(vault.index).toMatchObject({ read: 0, created: 0, updated: 0, removed: 0 });
    await vault.close();

    writeFileSync(join(folder, "B.md"), "b changed\n");
    // Same size, new mtime, same bytes: hashed, not re-indexed.
    utimesSync(join(folder, "C.md"), new Date(), new Date(Date.now() + 5000));
    vault = await openTestVault(folder, { databasePath });
    expect(vault.index.read).toBe(2);
    expect((await vault.store.getDoc(await idOf(vault, "B")))!.body!.markdown).toBe("b changed\n");
    await vault.close();
  });

  test("a rename while closed keeps the id", async () => {
    const folder = fixtureVault({ "Old.md": "content\n", "Ref.md": "[[Old]]\n" });
    const databasePath = join(tempDir(), "db.sqlite");
    let vault = await openTestVault(folder, { databasePath });
    const id = await idOf(vault, "Old");
    await vault.close();
    cpSync(join(folder, "Old.md"), join(folder, "Moved.md"));
    rmSync(join(folder, "Old.md"));
    vault = await openTestVault(folder, { databasePath });
    expect(await idOf(vault, "Moved")).toBe(id);
    expect(vault.index.moved).toBe(1);
    // The id is recorded in the sidecar so a rebuild gives it back.
    expect(snapshot(folder, { lydie: true })[".lydie/ids.json"]).toContain(id);
  });
});

describe("rebuild rule (S4)", () => {
  test("deleting the database and reopening gives the same workspace", async () => {
    const folder = fixtureVault({
      "Inbox.md": "Links: [[Alpha]], [[Projects/Beta#Plan]], [rel](Projects/Gamma.md)\n",
      "Alpha.md": "---\ntags: [x]\n---\nalpha ^a1\n",
      "Projects/Beta.md": "## Plan\n\nbeta\n",
      "Projects/Gamma.md": "gamma [[Alpha#^a1]]\n",
      "Projects/Zeta.md": "zeta\n",
      "Archive/Old.md": "old\n",
    });
    const vault = await openTestVault(folder);
    const ops = vault.runtime.ops;
    const ws = vault.workspaceId;
    const projects = await idOf(vault, "Projects");
    // Manual order, renames and moves of pristine notes, new notes, properties, body edits, trash.
    await ops.doc.move({
      id: await idOf(vault, "Zeta"),
      parentId: projects,
      beforeId: await idOf(vault, "Beta"),
    });
    await ops.doc.rename({ id: await idOf(vault, "Alpha"), title: "Alpha prime" });
    await ops.doc.move({ id: await idOf(vault, "Gamma"), parentId: await idOf(vault, "Archive") });
    const created = await ops.doc.create({
      workspaceId: ws,
      parentId: projects,
      title: "New",
      markdown: "[[Inbox]]\n",
    });
    await ops.doc.create({ workspaceId: ws, parentId: created.id, title: "Child" });
    await ops.doc.move({ id: created.id, parentId: projects, beforeId: await idOf(vault, "Zeta") });
    await ops.doc.setProperties({ id: await idOf(vault, "Beta"), set: { status: "done" } });
    await ops.doc.updateBody({
      id: await idOf(vault, "Inbox"),
      edits: [{ oldStr: "Links", newStr: "All links" }],
    });
    await ops.doc.delete({ id: await idOf(vault, "Old") });
    await addAttachment(vault.runtime, vault.blob, {
      workspaceId: ws,
      filename: "a.txt",
      contentType: "text/plain",
      data: new TextEncoder().encode("hi"),
    });

    const before = await workspaceOf(vault);
    const attachmentsBefore = await vault.runtime.ops.attachment.list({
      workspaceId: ws,
      includeDeleted: true,
    });
    const disk = snapshot(folder, { lydie: true });
    await vault.close();
    rmSync(vault.databasePath);

    const rebuilt = await openTestVault(folder);
    expect(rebuilt.workspaceId).toBe(ws);
    expect(await workspaceOf(rebuilt)).toEqual(before);
    expect(
      await rebuilt.runtime.ops.attachment.list({ workspaceId: ws, includeDeleted: true }),
    ).toEqual(attachmentsBefore);
    // Rebuilding writes nothing.
    expect(snapshot(folder, { lydie: true })).toEqual(disk);
    // The trash came back too and can be restored.
    await rebuilt.runtime.ops.doc.restore({ id: await idOf(rebuilt, "Old") });
    expect(existsSync(join(folder, "Archive/Old.md"))).toBe(true);
  });
});

describe("no-op round trip", () => {
  test.if(!!process.env.LYDIE_CORPUS)(
    "opening and closing the Obsidian help vault changes no byte",
    async () => {
      const folder = join(tempDir(), "help");
      cpSync(join(HELP_VAULT, "en"), folder, { recursive: true });
      const before = hashes(folder);
      const started = performance.now();
      const vault = await openTestVault(folder);
      const ms = performance.now() - started;
      console.log(
        `help vault (en): ${Object.keys(before).length} files, ${vault.index.documents} documents, opened in ${ms.toFixed(0)} ms (index ${vault.index.ms} ms)`,
      );
      await vault.close();
      expect(hashes(folder)).toEqual(before);
    },
    30_000,
  );
});

describe("indexing in the background", () => {
  // 1,200 notes are written in three chunks of 500.
  for (const [when, at] of [
    ["reading the notes", (v: Vault) => v.status().total > 0],
    ["writing the first notes", (v: Vault) => v.status().indexed === 500],
  ] as const) {
    test(`closing while ${when} does not wait for the rest, which the next open reads`, async () => {
      const files: Record<string, string> = { "Folder/Stays.md": "[[Note 7]]\n" };
      for (let i = 0; i < 1200; i++) files[`Note ${i}.md`] = `Note ${i} [[Note ${i + 1}]]\n`;
      const folder = fixtureVault(files);
      const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
      const errors: unknown[] = [];
      const vault = await openTestVault(folder, {
        databasePath,
        indexInBackground: true,
        onError: (error) => errors.push(error),
      });
      const closed = new Promise<void>((resolve, reject) => {
        const off = vault.bridge.onStatus(() => {
          if (!at(vault)) return;
          off();
          vault.close().then(resolve, reject);
        });
      });
      await closed;
      expect(vault.index.documents).toBe(0);
      expect(vault.status()).toMatchObject({ state: "closed", error: null });
      expect(errors).toEqual([]);

      const again = await openTestVault(folder, { databasePath });
      const fresh = await openTestVault(folder);
      expect(again.index.read).toBe(1201);
      expect(await workspaceOf(again)).toEqual(await workspaceOf(fresh));
    }, 60_000);
  }

  test("closing does not wait for the first screen that holds the index back", async () => {
    const vault = await openTestVault(fixtureVault({ "A.md": "a\n" }), {
      indexInBackground: true,
      indexAfter: new Promise(() => {}),
    });
    await vault.close();
    expect(vault.status().state).toBe("closed");
  });

  test("a new folder opens without waiting for the first screen, which comes after it", async () => {
    const vault = await openTestVault(fixtureVault({}), {
      indexInBackground: true,
      indexAfter: new Promise(() => {}),
    });
    expect(await vault.store.listTree(vault.workspaceId)).toEqual([]);
    await vault.close();
  });

  test("the database is there at once; writes and open documents wait for the index", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 6; i++)
      files[`Folder ${i % 2}/Note ${i}.md`] = `Note ${i} [[Note ${i + 1}]]\n`;
    const folder = fixtureVault(files);
    const databasePath = join(tempDir("lydie-db-"), "workspace.sqlite");
    const first = await openTestVault(folder, { databasePath });
    await first.close();
    writeFileSync(join(folder, "Folder 0/Note 0.md"), "Changed while closed\n");

    const vault = await openTestVault(folder, { databasePath, indexInBackground: true });
    // Nothing indexed yet; what the database had is readable.
    expect(vault.index).toMatchObject({ read: 0, documents: 0 });
    expect(["opening", "indexing"]).toContain(vault.status().state);
    expect((await vault.store.listTree(vault.workspaceId)).length).toBe(8);
    // An operation's file waits for the index, and lands.
    const created = await vault.runtime.ops.doc.create({
      workspaceId: vault.workspaceId,
      title: "During",
      markdown: "x\n",
    });
    const report = await vault.indexed;
    expect(report.read).toBe(1);
    expect(vault.index).toBe(report);
    expect(vault.status().state).toBe("ready");
    expect(vault.bridge.pathOf(created.id)).toBe("During.md");
    expect(existsSync(join(folder, "During.md"))).toBe(true);
    const changed = await vault.store.getDoc(await idOf(vault, "Note 0"), { includeBody: true });
    expect(changed?.body?.markdown).toBe("Changed while closed\n");
  });

  test("an empty folder is indexed before it opens, with its Getting started page", async () => {
    const folder = fixtureVault({});
    const vault = await openTestVault(folder, { indexInBackground: true, gettingStarted: true });
    expect(vault.status().state).toBe("ready");
    expect(vault.gettingStartedId).not.toBeNull();
  });
});

test("search shows a folder's notes as their reader sees them, read from disk and saved here (LYD-792)", async () => {
  const vault = await openTestVault(
    fixtureVault({
      "Kitchen.md":
        "## Contacts\n\nAsk [[Expenses.base#Renovation|the budget]] or **Ada**.\n\n| Tap | 120 |\n| --- | --- |\n",
    }),
  );
  const excerpt = async (query: string) =>
    (await vault.store.search(vault.workspaceId, query)).map(({ snippet }) => snippet);
  expect(await excerpt("budget")).toEqual([
    "Contacts\nAsk the <mark>budget</mark> or Ada.\nTap\n120",
  ]);
  const { id } = (await vault.store.search(vault.workspaceId, "tap"))[0]!;
  await vault.runtime.ops.doc.updateBody({ id, markdown: "- [ ] Call `the` *plumber*\n" });
  expect(await excerpt("plumber")).toEqual(["Call the <mark>plumber</mark>"]);
});
