import { afterEach, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";

import { append, PAGE, pushRaw, until } from "../test/devices.ts";
import { TestRelay } from "../test/test-relay.ts";
import { SyncClient } from "./client.ts";
import { createRelayCollab } from "./collab.ts";
import { fileText, fileTextOf } from "./page.ts";
import { memoryStorage } from "./storage.ts";
import type { SyncStorage } from "./storage.ts";

const OTHER = "page-2";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

async function device(relay: TestRelay, user: string, storage: SyncStorage = memoryStorage()) {
  const client = await SyncClient.open(storage);
  cleanup.push(() => client.disconnect());
  client.connect(relay.transport(user));
  await until(() => client.idle, `${user} to be in step`);
  return client;
}

const bad: Record<string, Uint8Array> = {
  "does not inflate": new Uint8Array([1, 0xff]),
  "inflates to a document that is none": new Uint8Array([0, 9, 9, 9, 9, 9, 9]),
  "inflates without end": new Uint8Array([1, ...deflateRawSync(new Uint8Array(100 << 20))]),
  "has a tag nobody knows": new Uint8Array([77, 1, 2, 3]),
};

test.each(Object.keys(bad))(
  "an update that %s stops its own page only, on a device that has it open, one that does not and one that joins",
  async (name) => {
    const relay = new TestRelay();
    const ada = await device(relay, "ada");
    for (const id of [PAGE, OTHER]) append(ada.doc(id), "Start.");
    await ada.whenIdle();
    const storage = memoryStorage();
    const bob = await device(relay, "bob", storage);
    append(bob.doc(OTHER), "Unsent.");
    await pushRaw(relay, "eve", PAGE, bad[name]!);
    await until(() => ada.seen === relay.head && bob.seen === relay.head, "it to arrive");
    const joined = await device(relay, "carl");

    for (const client of [ada, bob, joined]) {
      expect(client.state).toBe("online");
      expect(fileTextOf(client, OTHER)).toBe("Start.\n\nUnsent.\n");
      expect(fileText(client.doc(PAGE))).toBe("Start.\n");
      expect(client.isUnreadable(PAGE)).toBe(true);
      expect([client.mayWrite(PAGE), client.mayWrite(OTHER)]).toEqual([false, true]);
    }
    await bob.save();
    const again = await device(relay, "bob", storage);
    expect(again.isUnreadable(PAGE)).toBe(true);

    relay.takeOut(PAGE, "eve");
    for (const client of [ada, bob, joined, again]) {
      await until(() => !client.isUnreadable(PAGE), "the page to be readable");
      expect(client.mayWrite(PAGE)).toBe(true);
      append(client.doc(PAGE), "More.");
      await client.whenIdle();
    }
    await until(() => ada.seen === relay.head, "all of it");
    expect(fileText(ada.doc(PAGE))).toBe(`Start.${"\n\nMore.".repeat(4)}\n`);
  },
);

test("no snapshot is made of a page that cannot be read whole", async () => {
  const relay = new TestRelay();
  const ada = await device(relay, "ada");
  append(ada.doc(PAGE), "Start.");
  await ada.whenIdle();
  await pushRaw(relay, "eve", PAGE, bad["does not inflate"]!);
  const joined = await device(relay, "bob");
  const said: string[] = [];
  joined.onSnapshotRefused = (doc) => said.push(doc);
  joined.compact([PAGE]);
  await joined.whenIdle();
  relay.takeOut(PAGE, "eve");
  await until(() => !joined.isUnreadable(PAGE), "the page");
  // A snapshot would be by bob, and have taken the place of these.
  relay.takeOut(PAGE, "bob");
  const late = await device(relay, "carl");
  expect(fileText(late.doc(PAGE))).toBe("Start.\n");
});

test("a page that cannot be read whole says so in the editor and takes no keys, until it can", async () => {
  const relay = new TestRelay();
  const ada = await device(relay, "ada");
  append(ada.doc(PAGE), "Start.");
  await ada.whenIdle();
  const collab = createRelayCollab({ client: ada });
  cleanup.push(() => collab.close());
  const page = collab.open(PAGE);
  await page.whenSynced();
  await pushRaw(relay, "eve", PAGE, bad["does not inflate"]!);
  await until(() => page.state.get().readOnly, "the state");
  expect(page.state.get()).toMatchObject({ reason: "unreadable", status: "synced" });
  relay.takeOut(PAGE, "eve");
  await until(() => page.state.get().replaced, "the reload");
  expect(collab.open(PAGE).state.get()).toMatchObject({ readOnly: false, reason: null });
});
