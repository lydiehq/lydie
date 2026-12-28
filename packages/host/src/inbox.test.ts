import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";
import { createObservable } from "@lydie/sync";

import { createInbox } from "./inbox.ts";
import type { Inbox, InboxItem } from "./inbox.ts";
import { openLocalWorkspace } from "./local-workspace.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let minute = 0;
const at = () => new Date(Date.UTC(2026, 0, 1, 0, minute++)).toISOString();

async function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "lydie-inbox-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  cleanups.push(() => store.close());
  const { workspaceId, runtime } = await openLocalWorkspace(store);
  const page = async (title: string, by: string) => {
    const { id } = await runtime.ops.doc.create({ workspaceId, title });
    await store.db.execute("UPDATE documents SET created_by = ? WHERE id = ?", [by, id]);
    return id;
  };
  // As sync writes them.
  const say = async (page: string, by: string, body: string, to?: string, kind = "comment") => {
    const id = uuid();
    await store.db.execute(
      `INSERT INTO threads (id, workspace_id, document_id, parent_id, kind, body, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, workspaceId, page, to ?? null, to ? null : kind, body, at(), at(), by],
    );
    return id;
  };
  return { store, workspaceId, runtime, page, say };
}

const synced = () => createObservable({ awaitingFirstSync: false });

function watch(store: Store, workspaceId: string, status = synced()) {
  const inbox = createInbox({ store, workspaceId, userId: "me", status });
  cleanups.push(() => inbox.close());
  inbox.subscribe(() => {});
  return inbox;
}
const says = (item: InboxItem) => (item.kind === "assigned" ? item.property : item.text);

async function settled(inbox: Inbox, what: (texts: string[]) => boolean) {
  const deadline = Date.now() + 3_000;
  for (;;) {
    const { items, isLoading } = inbox.get();
    if (!isLoading && what(items.map(says))) return items;
    if (Date.now() > deadline) throw new Error(`Still ${JSON.stringify(inbox.get())}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("replies to me and comments on my pages are listed, and nothing else that is said", async () => {
  const { store, workspaceId, page, say } = await workspace();
  const [mine, theirs] = [await page("Mine", "me"), await page("Theirs", "ben")];
  const inbox = watch(store, workspaceId);
  await settled(inbox, (texts) => texts.length === 0);
  await say(mine, "ben", "on my page");
  await say(mine, "agent:claude:s:me", "a note of my agent's", undefined, "note");
  await say(mine, "me", "my own");
  await say(theirs, "ben", "not for me");
  const asked = await say(theirs, "me", "my question");
  await say(theirs, "ben", "an answer", asked);
  await say(theirs, "agent:claude:s:me", "my agent's answer", asked);
  const other = await say(theirs, "ben", "between others");
  await say(theirs, "ann", "before I joined", other);
  await say(theirs, "me", "I join", other);
  await say(theirs, "ann", "after I joined", other);
  const items = await settled(inbox, (texts) => texts.includes("after I joined"));
  expect(items.map((item) => [item.kind, says(item), item.isRead])).toEqual([
    ["reply", "after I joined", false],
    ["reply", "my agent's answer", false],
    ["reply", "an answer", false],
    ["comment", "on my page", false],
  ]);
  expect(items[0]).toMatchObject({ threadId: other, documentId: theirs, title: "Theirs" });
});

test("what was there before is not news, what was read stays read, and all can be read at once", async () => {
  const { store, workspaceId, page, say } = await workspace();
  const mine = await page("Mine", "me");
  await say(mine, "ben", "old");
  // Not before the workspace has been downloaded, or all of it would be unread afterwards.
  const status = createObservable({ awaitingFirstSync: true });
  const early = watch(store, workspaceId, status);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(early.get().isLoading).toBe(true);
  await say(mine, "ben", "came with it");
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(early.get().isLoading).toBe(true);
  // Nothing in the database changes any more: that the download is over has to be heard.
  status.set({ awaitingFirstSync: false });
  await settled(early, (texts) => texts.length === 2);
  expect(early.get().unread).toBe(0);
  const first = await say(mine, "ben", "first");
  await say(mine, "ben", "second");
  await settled(early, (texts) => texts.length === 4);
  expect(early.get().unread).toBe(2);
  early.markRead(first);
  expect(early.get().unread).toBe(1);
  await early.close();

  const later = watch(store, workspaceId);
  await settled(later, (texts) => texts.length === 4);
  expect(
    later
      .get()
      .items.filter((item) => !item.isRead)
      .map(says),
  ).toEqual(["second"]);
  later.markAllRead();
  expect(later.get().unread).toBe(0);
});

test("being put on a row is news once, unless I did it, and again after I was taken off", async () => {
  const { store, workspaceId, runtime } = await workspace();
  const { database } = await runtime.ops.database.create({ workspaceId, title: "Tasks" });
  const databaseId = database.id;
  await runtime.ops.database.changeSchema({
    databaseId,
    add: [{ name: "Assignee", type: "person", key: "Assignee" }],
  });
  const row = async (title: string) =>
    (await runtime.ops.database.createRow({ databaseId, title })).id;
  // As sync writes a row someone changed.
  const assign = (id: string, people: string[], by: string) =>
    store.db.execute(
      "UPDATE documents SET properties = ?, updated_by = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify({ Assignee: people }), by, at(), id],
    );
  const [before, one, own] = [await row("Before"), await row("One"), await row("Own")];
  await assign(before, ["me"], "ben");
  const inbox = watch(store, workspaceId);
  await settled(inbox, (texts) => texts.length === 0);
  await assign(own, ["me"], "me");
  await assign(one, ["ann", "me"], "ben");
  const [item] = await settled(inbox, (texts) => texts.length === 1);
  expect(item).toMatchObject({ kind: "assigned", title: "One", property: "Assignee", by: "ben" });
  inbox.markAllRead();

  await assign(one, ["me"], "ann");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(inbox.get().unread).toBe(0);
  await assign(one, ["ann"], "ann");
  await settled(inbox, (texts) => texts.length === 0);
  await assign(one, ["me"], "ann");
  await settled(inbox, (texts) => texts.length === 1);
  expect(inbox.get().unread).toBe(1);
});
