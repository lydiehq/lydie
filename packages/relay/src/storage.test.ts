import { afterEach, describe, expect, test } from "bun:test";

import { append, PAGE, until } from "../test/devices.ts";
import { storageScenarios } from "../test/storage-scenarios.ts";
import { TestRelay } from "../test/test-relay.ts";
import { SyncClient } from "./client.ts";
import type { Refusal } from "./client.ts";
import { threadsOf } from "./kinds.ts";
import { fileText, fromFile, pageFileOf } from "./page.ts";
import { memoryStorage } from "./storage.ts";
import type { SyncStorage } from "./storage.ts";

describe("in memory", () => {
  test.each(storageScenarios.map(({ name, run }) => [name, run] as const))("%s", async (_, run) => {
    const storage = memoryStorage();
    await run(() => storage);
  });
});

const open: SyncClient[] = [];
afterEach(() => {
  for (const client of open.splice(0)) client.disconnect();
});

const tab = async (storage: SyncStorage) => {
  const client = await SyncClient.open(storage);
  const refusals: Refusal[] = [];
  client.onRefused = (list) => refusals.push(...list);
  open.push(client);
  return { client, refusals };
};

// Tab B types without a connection and is closed; then something happens to the page in tab A.
describe.each(["restored", "refused", "taken away"] as const)("a page %s in one tab", (how) => {
  test("keeps what another had still to send, until the relay takes it or hands it back", async () => {
    const relay = new TestRelay();
    const bob = await tab(memoryStorage());
    bob.client.connect(relay.transport("bob"));
    await bob.client.whenIdle();
    fromFile(bob.client.doc(PAGE), "P", "Start.\n");
    await bob.client.whenIdle();
    const storage = memoryStorage();
    const a = await tab(storage);
    a.client.connect(relay.transport("ann"));
    await a.client.whenIdle();
    await a.client.save();
    a.client.disconnect();
    const b = await tab(storage);
    append(b.client.doc(PAGE), "Typed in B.");
    await b.client.save();

    if (how === "restored") relay.takeOut(PAGE, "nobody");
    else relay.setLevel("ann", PAGE, how === "refused" ? "view" : "none");
    if (how === "refused") append(a.client.doc(PAGE), "Typed in A.");
    const told: string[] = [];
    a.client.subscribe((event) => told.push(event.type));
    a.client.connect(relay.transport("ann"));
    await until(() => told.includes(how === "taken away" ? "gone" : "reload"), "it");
    await a.client.whenIdle();
    await a.client.save();
    a.client.disconnect();

    const next = await tab(storage);
    expect(next.client.unsent(PAGE)).toBe(1);
    next.client.connect(relay.transport("ann"));
    await next.client.whenIdle();
    if (how === "restored") {
      await until(() => bob.client.seen === relay.head, "the edit");
      expect(fileText(bob.client.doc(PAGE))).toBe("Start.\n\nTyped in B.\n");
      expect(next.refusals).toEqual([]);
    } else {
      expect(next.refusals.map((r) => r.reason)).toEqual(["forbidden"]);
      const [lost] = next.refusals;
      if (lost?.kind !== "document") throw new Error("no page handed back");
      if (how === "refused") expect(pageFileOf(lost.state).text).toContain("Typed in B.");
    }
    await next.client.save();
    const { updates } = await storage.load();
    expect(updates.filter((u) => u.unsent)).toEqual([]);
  });
});

test("a device that stops before a relay without its log has everything again gives it the rest later", async () => {
  const relay = new TestRelay();
  const storage = memoryStorage();
  const ada = await tab(storage);
  ada.client.connect(relay.transport("ada"));
  await ada.client.whenIdle();
  fromFile(ada.client.doc(PAGE), "P", "Safe.\n");
  await ada.client.whenIdle();
  const through = relay.head;
  append(ada.client.doc(PAGE), "Lost.");
  const said = { op: "create", target: "t", payload: new Uint8Array([65]) } as const;
  const comment = ada.client.append(threadsOf(PAGE), said);
  await ada.client.whenIdle();
  await ada.client.save();
  relay.lose(through);
  await until(() => ada.client.state === "offline", "the end");
  // It hears of the loss, and nothing it sends after that arrives.
  ada.client.connect((handlers) => {
    const link = relay.transport("ada")(handlers);
    let sent = 0;
    return { ...link, send: (bytes) => void (sent++ ? null : link.send(bytes)) };
  });
  await until(() => ada.client.state === "online", "the greeting");
  await ada.client.save();
  ada.client.disconnect();
  expect(relay.head).toBe(through);

  const again = await tab(storage);
  expect(again.client.seen).toBe(through);
  again.client.connect(relay.transport("ada"));
  await again.client.whenIdle();
  await again.client.save();
  const bob = await tab(memoryStorage());
  bob.client.connect(relay.transport("bob"));
  await bob.client.whenIdle();
  expect(fileText(bob.client.doc(PAGE))).toBe("Safe.\n\nLost.\n");
  expect(bob.client.records(threadsOf(PAGE)).map((r) => r.id)).toEqual([comment]);
  // Once is enough.
  const { head } = relay;
  again.client.disconnect();
  const third = await tab(storage);
  third.client.connect(relay.transport("ada"));
  await third.client.whenIdle();
  expect(relay.head).toBe(head);
});
