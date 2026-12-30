import { afterEach, expect, test } from "bun:test";

import { TestRelay } from "../test/test-relay.ts";
import { SyncClient } from "./client.ts";
import { createRelayCollab } from "./collab.ts";
import { edit, editorSchema, fileText } from "./page.ts";
import { memoryStorage } from "./storage.ts";
import type { SyncStorage } from "./storage.ts";

const PAGE = "page-1";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

function append(ydoc: Parameters<typeof edit>[0], text: string) {
  edit(ydoc, (tr) => {
    const s = editorSchema();
    tr.insert(tr.doc.content.size, s.node("paragraph", null, [s.text(text)]));
  });
}

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function device(relay: TestRelay, user: string, storage?: SyncStorage) {
  const client = storage ? await SyncClient.open(storage) : new SyncClient();
  const collab = createRelayCollab({
    client,
    user: { name: user, color: "#112233" },
    presenceMs: 0,
  });
  client.connect(relay.transport(user));
  cleanup.push(() => {
    collab.close();
    client.disconnect();
  });
  await client.whenIdle();
  return { client, collab, connect: () => client.connect(relay.transport(user)) };
}

const names = ({ awareness }: { awareness: { getStates(): Map<number, unknown> } }) =>
  [...awareness.getStates().values()]
    .map((state) => (state as { user?: { name: string } }).user?.name)
    .sort();

test("an edit made offline survives the client and arrives once", async () => {
  const relay = new TestRelay();
  const storage = memoryStorage();
  const bob = await device(relay, "bob");
  const before = await device(relay, "ada", storage);
  append(before.client.doc(PAGE), "First.");
  await before.client.whenIdle();
  before.client.disconnect();
  append(before.client.doc(PAGE), "Written offline.");
  await before.client.save();

  const after = await SyncClient.open(storage);
  expect(after.unsent(PAGE)).toBe(1);
  after.connect(relay.transport("ada"));
  await after.whenIdle();
  await until(() => bob.client.seen === after.seen, "the edit");
  expect(fileText(bob.client.doc(PAGE))).toBe("First.\n\nWritten offline.\n");
  await after.save();
  const again = await SyncClient.open(storage);
  expect(again.unsent(PAGE)).toBe(0);
  expect(fileText(again.doc(PAGE))).toBe("First.\n\nWritten offline.\n");
  after.disconnect();
});

test("a change that could not be stored is stored by the next save", async () => {
  const kept = memoryStorage();
  let isFull = true;
  const client = await SyncClient.open({
    load: () => kept.load(),
    save: (change) => (isFull ? Promise.reject(new Error("full")) : kept.save(change)),
  });
  append(client.doc(PAGE), "One.");
  const failure = await client.save().catch((error: Error) => error.message);
  expect(failure).toBe("full");
  append(client.doc(PAGE), "Two.");
  isFull = false;
  await client.save();
  expect(fileText((await SyncClient.open(kept)).doc(PAGE))).toBe("One.\n\nTwo.\n");
});

test("two clients on one storage do not lose each other's updates", async () => {
  const relay = new TestRelay();
  const storage = memoryStorage();
  const behind = await device(relay, "ada", storage);
  const ahead = await device(relay, "ada", storage);
  append(behind.client.doc(PAGE), "One.");
  await until(() => ahead.client.seen === 1, "the first update");
  await behind.client.whenIdle();
  behind.client.disconnect();
  append(ahead.client.doc(PAGE), "Two.");
  await ahead.client.whenIdle();
  await ahead.client.save();
  append(behind.client.doc(PAGE), "Three.");
  await behind.client.save();

  const next = await SyncClient.open(storage);
  expect(next.seen).toBe(2);
  const text = fileText(next.doc(PAGE));
  for (const word of ["One.", "Two.", "Three."]) expect(text).toContain(word);
  expect(next.unsent(PAGE)).toBe(1);
});

test("what was refused goes with the first change after access is given", async () => {
  const relay = new TestRelay();
  const ada = await device(relay, "ada");
  const vera = await device(relay, "vera");
  relay.setReadOnly("vera", PAGE);
  const page = vera.collab.open(PAGE);
  append(page.ydoc, "Refused.");
  await until(() => page.state.get().readOnly, "the refusal");
  expect(page.state.get()).toMatchObject({ level: "view", unsent: true });
  const failure = await page.whenSynced().catch((error: Error) => error.message);
  expect(failure).toContain("read-only");
  expect(ada.client.has(PAGE)).toBe(false);

  relay.setWritable("vera", PAGE);
  append(page.ydoc, "Allowed.");
  await until(() => page.state.get().status === "synced", "the changes to be taken");
  expect(page.state.get().readOnly).toBe(false);
  await until(() => ada.client.has(PAGE), "the page");
  expect(fileText(ada.client.doc(PAGE))).toBe("Refused.\n\nAllowed.\n");
});

test("others see who has the page open, until they let it go or lose their connection", async () => {
  const relay = new TestRelay();
  const ada = await device(relay, "ada");
  append(ada.client.doc(PAGE), "Hello.");
  await ada.client.whenIdle();
  const bob = await device(relay, "bob");
  const adas = ada.collab.open(PAGE);
  const bobs = bob.collab.open(PAGE);
  await until(() => names(adas).length === 2 && names(bobs).length === 2, "each other");
  expect(names(adas)).toEqual(["ada", "bob"]);
  // Nothing of Ada's is still on its way once this has arrived.
  ada.collab.setUser({ name: "Ada", color: "#112233" });
  await until(() => names(bobs).includes("Ada"), "the new name");

  bob.client.disconnect();
  expect(names(bobs)).toEqual(["bob"]);
  bob.connect();
  await until(() => names(bobs).length === 2, "ada again");

  adas.release();
  await until(() => names(bobs).length === 1, "ada to go");
  const heard: string[] = [];
  bob.client.onPresence = (_doc, author) => heard.push(author);
  ada.collab.setUser({ name: "Ada L.", color: "#112233" });
  append(ada.client.doc(PAGE), "Still here, page closed.");
  await ada.client.whenIdle();
  await until(() => bob.client.seen === ada.client.seen, "the edit");
  expect(heard).toEqual([]);
});

test("a page let go offline stays open until its changes are sent", async () => {
  const relay = new TestRelay();
  const ada = await device(relay, "ada");
  const bob = await device(relay, "bob");
  ada.client.disconnect();
  const page = ada.collab.open(PAGE);
  append(page.ydoc, "Typed and closed.");
  page.release();
  expect(page.state.get()).toMatchObject({ status: "offline", unsyncedChanges: 1 });
  ada.connect();
  await until(() => ada.client.openCount === 0, "the page to close");
  await until(() => bob.client.has(PAGE), "the page");
  expect(fileText(bob.client.doc(PAGE))).toBe("Typed and closed.\n");
});

test("a page access is lost to becomes unavailable, also when opened again", async () => {
  const relay = new TestRelay();
  const storage = memoryStorage();
  const ada = await device(relay, "ada", storage);
  const page = ada.collab.open(PAGE);
  append(page.ydoc, "Shared for now.");
  await page.whenSynced();
  relay.revoke("ada", PAGE);
  await until(() => page.state.get().status === "unavailable", "the loss");
  expect(page.state.get()).toMatchObject({ readOnly: true, reason: "forbidden" });
  expect(ada.collab.open(PAGE).state.get().status).toBe("unavailable");
  await ada.client.save();
  expect((await storage.load()).updates).toEqual([]);
});
