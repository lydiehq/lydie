import { afterEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { append, noise, PAGE, until } from "../test/devices.ts";
import { TestRelay } from "../test/test-relay.ts";
import { SyncClient } from "./client.ts";
import type { ClientOptions, Refusal } from "./client.ts";
import { threadsOf } from "./kinds.ts";
import { foldThreads } from "./log.ts";
import { aesSeal } from "./node.ts";
import { fileText, fromFile } from "./page.ts";
import { decodeClient, encode, MAX_PUSH_RECORDS } from "./protocol.ts";
import type { ClientMessage, RelayMessage } from "./protocol.ts";
import { squeezeSnapshot, wrap } from "./seal.ts";
import { memoryStorage } from "./storage.ts";
import type { SyncStorage } from "./storage.ts";
import type { Transport } from "./transport.ts";

const OTHER = "page-2";
const THREADS = threadsOf(PAGE);
const utf8 = new TextEncoder();
const open: SyncClient[] = [];
afterEach(() => {
  for (const client of open.splice(0)) client.disconnect();
});

async function device(
  relay: TestRelay,
  user: string,
  storage?: SyncStorage,
  options: ClientOptions = {},
) {
  const client = storage ? await SyncClient.open(storage, options) : new SyncClient(options);
  const refusals: Refusal[] = [];
  client.onRefused = (list) => refusals.push(...list);
  open.push(client);
  client.connect(relay.transport(user));
  await client.whenIdle();
  return { client, refusals };
}

// What a client sends over it, decoded, and the size of each message.
function spied(transport: Transport) {
  const sent: { message: ClientMessage; bytes: number }[] = [];
  const spy: Transport = (handlers) => {
    const link = transport(handlers);
    return {
      ...link,
      send(bytes) {
        sent.push({ message: decodeClient(bytes), bytes: bytes.byteLength });
        link.send(bytes);
      },
    };
  };
  return { sent, spy, pushes: () => sent.filter(({ message }) => message.type === "push") };
}

const say = (client: SyncClient, text: string) =>
  client.append(THREADS, { op: "create", target: "thread", payload: utf8.encode(text) });
const said = (client: SyncClient) =>
  foldThreads(client.records(THREADS)).flatMap((t) =>
    t.comments.map((c) => new TextDecoder().decode(c.payload)),
  );
const textOf = (state: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return fileText(doc);
};

describe("what a device keeps between runs", () => {
  test("comments, received and not sent yet, survive, and a deleted one leaves its words nowhere", async () => {
    const relay = new TestRelay();
    const storage = memoryStorage();
    const bob = await device(relay, "bob");
    const ada = await device(relay, "ada", storage);
    append(ada.client.doc(PAGE), "Hello.");
    const doomed = say(ada.client, "wombat");
    say(ada.client, "stays");
    await ada.client.whenIdle();
    await ada.client.save();
    bob.client.append(THREADS, { op: "delete", target: doomed });
    await bob.client.whenIdle();
    await until(() => ada.client.seen === bob.client.seen, "the deletion");
    ada.client.disconnect();
    say(ada.client, "from the train");
    await ada.client.save();
    const { records } = await storage.load();
    expect(records.map(({ record }) => new TextDecoder().decode(record.payload))).toEqual([
      "",
      "stays",
      "",
    ]);

    const again = await SyncClient.open(storage);
    expect(said(again)).toEqual(["stays"]);
    expect(again.drafts(THREADS)).toHaveLength(1);
    again.connect(relay.transport("ada"));
    await again.whenIdle();
    await until(() => bob.client.seen === again.seen, "the comment");
    expect(said(bob.client)).toEqual(["stays", "from the train"]);
    await again.save();
    expect((await storage.load()).items).toEqual([]);
    again.disconnect();
  });

  test("a change across two pages is still all or nothing after a restart, a raised model with it", async () => {
    const relay = new TestRelay();
    const storage = memoryStorage();
    const ada = await device(relay, "ada", storage, { model: 2 });
    fromFile(ada.client.doc(PAGE), "One", "One.\n");
    fromFile(ada.client.doc(OTHER), "Two", "Two.\n");
    await ada.client.whenIdle();
    ada.client.disconnect();
    append(ada.client.doc(PAGE), "Before.");
    ada.client.atomic(() => {
      ada.client.raise(PAGE, 2);
      append(ada.client.doc(PAGE), "half");
      append(ada.client.doc(OTHER), "other half");
      say(ada.client, "and a comment");
    });
    append(ada.client.doc(PAGE), "After.");
    await ada.client.save();
    relay.setLevel("ada", OTHER, "view");

    const again = await SyncClient.open(storage, { model: 2 });
    const refusals: Refusal[] = [];
    again.onRefused = (list) => refusals.push(...list);
    const { spy, pushes } = spied(relay.transport("ada"));
    again.connect(spy);
    await again.whenIdle();
    const [first, second] = pushes().map(({ message }) => message);
    expect(first).toMatchObject({ atomic: false, models: [], items: [{ doc: PAGE }] });
    expect(second).toMatchObject({
      atomic: true,
      models: [{ doc: PAGE, model: 2 }],
      items: [{ doc: PAGE }, { doc: OTHER }],
      records: [{ doc: THREADS, op: "create" }],
    });
    expect(refusals.map((r) => `${r.doc} ${r.reason}`).sort()).toEqual([
      `${PAGE} atomic`,
      `${OTHER} forbidden`,
      `${THREADS} atomic`,
    ]);
    const bob = await device(relay, "bob");
    expect(fileText(bob.client.doc(PAGE))).toBe("One.\n\nBefore.\n");
    expect(fileText(bob.client.doc(OTHER))).toBe("Two.\n");
    expect(bob.client.tooOldFor(PAGE)).toBeNull();
    again.disconnect();
  });

  // What is stored must be the page without the refused edit at every moment, or a device that stops
  // before the relay's copy arrives keeps the edit for good, or misses an update for good.
  test("a device that stops between a refusal and the reload starts with the page as others have it", async () => {
    const relay = new TestRelay();
    const storage = memoryStorage();
    const bob = await device(relay, "bob");
    const ada = await device(relay, "ada", storage);
    append(ada.client.doc(PAGE), "Taken.");
    ada.client.disconnect();
    append(ada.client.doc(PAGE), "Also taken.");
    // Both edits share a stored row; the relay takes the first of them only.
    const { client } = ada;
    let isLate = false;
    client.connect((handlers) => {
      const link = relay.transport("ada")(handlers);
      return {
        ...link,
        send(bytes) {
          const { type } = decodeClient(bytes);
          if (type === "push" && !isLate) {
            isLate = true;
            append(client.doc(PAGE), "Refused.");
            void client.save();
            link.send(bytes);
            setImmediate(() => relay.setLevel("ada", PAGE, "view"));
          } else if (type !== "fetch") link.send(bytes);
        },
      };
    });
    await until(() => ada.refusals.length > 0, "the refusal");
    append(bob.client.doc(PAGE), "Meanwhile.");
    await bob.client.whenIdle();
    await until(() => client.seen === bob.client.seen, "the other edit");
    await client.save();
    client.disconnect();

    const again = await SyncClient.open(storage);
    expect(again.unsent(PAGE)).toBe(0);
    expect(again.seen).toBe(bob.client.seen);
    expect(fileText(again.doc(PAGE))).toBe("Taken.\n\nAlso taken.\n\nMeanwhile.\n");
    expect(again.mayWrite(PAGE)).toBe(false);
  });
});

test("what is kept is stored in one write with the changes of its task, and handed over once", async () => {
  const storage = memoryStorage();
  const changes: string[] = [];
  const watched: SyncStorage = {
    load: () => storage.load(),
    save(change) {
      changes.push(`${change.add.length} ${change.kept.map((k) => k.key).join()}`);
      return storage.save(change);
    },
  };
  const client = await SyncClient.open(watched);
  append(client.doc(PAGE), "One.");
  client.keep("mine:a", "1");
  await client.save();
  client.keep("mine:b", "2");
  client.keep("mine:a", null);
  await client.save();
  expect(changes).toEqual(["1 mine:a", "0 mine:b,mine:a"]);
  const again = await SyncClient.open(storage);
  expect([...again.takeKept("mine:")]).toEqual([["mine:b", "2"]]);
  expect(again.takeKept("mine:").size).toBe(0);
});

test("with `storesFirst` the relay gets a change only once it is stored, those of a dropped connection too", async () => {
  const relay = new TestRelay();
  const storage = memoryStorage();
  const held: (() => void)[] = [];
  let holds = false;
  const slow: SyncStorage = {
    load: () => storage.load(),
    async save(change) {
      if (holds) await new Promise<void>((resolve) => held.push(resolve));
      await storage.save(change);
    },
  };
  const { client } = await device(relay, "ada", slow);
  client.storesFirst = true;
  holds = true;
  append(client.doc(PAGE), "One.");
  await until(() => held.length === 1, "the first save");
  append(client.doc(PAGE), "Two.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(relay.head).toBe(0);
  client.disconnect();
  client.connect(relay.transport("ada"));
  await until(() => client.state === "online", "the connection");
  expect(relay.head).toBe(0);
  holds = false;
  for (const release of held.splice(0)) release();
  await client.whenIdle();
  const { client: late } = await device(relay, "bob");
  expect(fileText(late.doc(PAGE))).toBe("One.\n\nTwo.\n");
});

describe("what a device may do", () => {
  test("it knows its level before it writes, is told of a change, and remembers it offline", async () => {
    const relay = new TestRelay();
    const storage = memoryStorage();
    const ada = await device(relay, "ada");
    for (const id of [PAGE, OTHER, "page-3"]) append(ada.client.doc(id), "Text.");
    await ada.client.whenIdle();
    relay.setLevel("vera", PAGE, "view");
    relay.setLevel("vera", OTHER, "comment");
    const { client } = await device(relay, "vera", storage);
    const known = (c: SyncClient) => [PAGE, OTHER, "page-3", "new"].map((id) => c.level(id));
    expect(known(client)).toEqual(["view", "comment", "full", null]);
    expect([PAGE, OTHER, threadsOf(OTHER), "new"].map((id) => client.mayWrite(id))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    const doc = client.doc(PAGE);
    relay.setLevel("vera", PAGE, "edit");
    await until(() => client.mayWrite(PAGE), "the change");
    expect(client.doc(PAGE)).toBe(doc);
    client.disconnect();
    relay.setLevel("vera", PAGE, "view");
    relay.setLevel("vera", "page-3", "none");
    await client.save();
    expect(known(await SyncClient.open(storage))).toEqual(["edit", "comment", "full", null]);
    client.connect(relay.transport("vera"));
    await client.whenIdle();
    expect(known(client)).toEqual(["view", "comment", null, null]);
  });

  test("access lost with edits waiting hands them over, online and after being away", async () => {
    const relay = new TestRelay();
    const ada = await device(relay, "ada", memoryStorage());
    for (const id of [PAGE, OTHER]) append(ada.client.doc(id), "Start.");
    await ada.client.whenIdle();
    const gone: string[][] = [];
    ada.client.onGone = (docs) => gone.push(docs);

    relay.setLevel("ada", PAGE, "none");
    append(ada.client.doc(PAGE), "Typed as access went.");
    await until(() => gone.length === 1, "the loss");
    ada.client.disconnect();
    append(ada.client.doc(OTHER), "Typed on the train.");
    relay.setLevel("ada", OTHER, "none");
    ada.client.connect(relay.transport("ada"));
    await ada.client.whenIdle();

    expect(gone).toEqual([[PAGE], [OTHER]]);
    expect(ada.client.ids()).toEqual([]);
    const handed = ada.refusals.map((r) => r.kind === "document" && [r.reason, textOf(r.state)]);
    expect(handed).toEqual([
      ["forbidden", "Start.\n\nTyped as access went.\n"],
      ["forbidden", "Start.\n\nTyped on the train.\n"],
    ]);
  });
});

describe("what is typed after a change was refused", () => {
  const start = async () => {
    const relay = new TestRelay();
    const bob = await device(relay, "bob");
    append(bob.client.doc(PAGE), "Start.");
    await bob.client.whenIdle();
    const ada = await device(relay, "ada");
    return { relay, ada, doc: ada.client.doc(PAGE) };
  };
  const shown = ({ refusals }: { refusals: Refusal[] }) =>
    refusals.flatMap((r) => (r.kind === "document" ? [[r.follows, textOf(r.state)]] : []));

  test("in the old document is handed back with it, until the relay's copy is here", async () => {
    const { relay, ada, doc } = await start();
    const steps: string[] = [];
    ada.client.subscribe((event) => {
      if (event.type === "refused" || event.type === "reload") steps.push(event.type);
      if (event.type === "refused" && steps.length < 3) append(doc, `Typed ${steps.length}.`);
    });
    append(doc, "Refused.");
    relay.setLevel("ada", PAGE, "view");
    await until(() => steps.includes("reload"), "the reload");
    expect(steps).toEqual(["refused", "refused", "refused", "reload"]);
    expect(shown(ada)).toEqual([
      [false, "Start.\n\nRefused.\n"],
      [true, "Start.\n\nRefused.\n\nTyped 1.\n"],
      [true, "Start.\n\nRefused.\n\nTyped 1.\n\nTyped 2.\n"],
    ]);
    const lost = ada.refusals.at(-1);
    expect(lost?.kind === "document" && Y.decodeUpdate(lost.lost).structs.length).toBeTruthy();
    // Dead now.
    append(doc, "Too late.");
    await ada.client.whenIdle();
    expect(shown(ada)).toHaveLength(3);
    expect(fileText(ada.client.doc(PAGE))).toBe("Start.\n");
  });

  test("is handed back when the connection ends before the copy comes", async () => {
    const { relay, ada, doc } = await start();
    append(doc, "Refused.");
    relay.setLevel("ada", PAGE, "view");
    await until(() => ada.refusals.length === 1, "the refusal");
    ada.client.disconnect();
    append(doc, "On the train.");
    await until(() => ada.refusals.length === 2, "what was typed");
    expect(shown(ada)[1]).toEqual([true, "Start.\n\nRefused.\n\nOn the train.\n"]);
  });
});

describe("a push larger than a message may be", () => {
  const LIMIT = 4096;

  test("is split between pages, edits and comments, and no more is under way than the relay takes", async () => {
    const relay = new TestRelay();
    const client = new SyncClient({ maxMessageBytes: LIMIT });
    open.push(client);
    const texts = Array.from({ length: 12 }, (_, i) => `${i} ${noise(300)}`);
    for (const [i, text] of texts.entries()) fromFile(client.doc(`p${i}`), `Page ${i}`, text);
    for (const text of texts) append(client.doc(PAGE), text);
    for (const text of texts) say(client, text);
    let underWay = 0;
    let most = 0;
    const { spy, sent, pushes } = spied((handlers) =>
      relay.transport("ada")({
        ...handlers,
        message(bytes) {
          handlers.message(bytes);
          underWay = 0;
        },
      }),
    );
    client.connect((handlers) => {
      const link = spy(handlers);
      return {
        ...link,
        send(bytes) {
          underWay += bytes.byteLength;
          most = Math.max(most, underWay);
          link.send(bytes);
        },
      };
    });
    await client.whenIdle();

    expect(pushes().length).toBeGreaterThan(5);
    expect(Math.max(...sent.map(({ bytes }) => bytes))).toBeLessThanOrEqual(LIMIT);
    expect(most).toBeLessThan(3 * LIMIT);
    const bob = await device(relay, "bob");
    for (const [i] of texts.entries()) {
      expect(fileText(bob.client.doc(`p${i}`))).toBe(fileText(client.doc(`p${i}`)));
    }
    expect(fileText(bob.client.doc(PAGE))).toBe(`${texts.join("\n\n")}\n`);
    expect(said(bob.client)).toEqual(texts);
  });

  test("is split by the number of its parts too", async () => {
    const relay = new TestRelay();
    const client = new SyncClient();
    open.push(client);
    const texts = Array.from({ length: MAX_PUSH_RECORDS + 1 }, (_, i) => `comment ${i}`);
    for (const text of texts) say(client, text);
    const { spy, pushes } = spied(relay.transport("ada"));
    client.connect(spy);
    await until(() => client.idle || client.state === "offline", "an answer");
    expect([client.state, pushes().length]).toEqual(["online", 2]);
    expect(said(client)).toEqual(texts);
  });

  test("and cannot be split is handed back, and the rest is sent", async () => {
    const relay = new TestRelay();
    const { client, refusals } = await device(relay, "ada", undefined, { maxMessageBytes: LIMIT });
    append(client.doc(PAGE), "Kept.");
    await client.whenIdle();
    append(client.doc(PAGE), noise(LIMIT));
    say(client, noise(LIMIT));
    say(client, "short");
    client.atomic(() => {
      for (let i = 0; i < 6; i++) append(client.doc(`all-${i}`), noise(500));
    });
    append(client.doc(OTHER), "small");
    await client.whenIdle();

    expect(client.state).toBe("online");
    const lost = refusals.map((r) => `${r.kind} ${r.doc} ${r.reason}`);
    const whole = Array.from({ length: 6 }, (_, i) => `document all-${i} invalid`);
    expect(lost).toEqual([`document ${PAGE} invalid`, `record ${THREADS} invalid`, ...whole]);
    const bob = await device(relay, "bob");
    expect(bob.client.ids().sort()).toEqual([PAGE, OTHER].sort());
    expect(fileText(bob.client.doc(PAGE))).toBe("Kept.\n");
    expect(fileText(client.doc(PAGE))).toBe("Kept.\n");
    expect(said(bob.client)).toEqual(["short"]);
  });
});

// A relay's end in the test's hands: what the client sent, and messages for it.
function scripted(options: ClientOptions = {}) {
  const client = new SyncClient(options);
  open.push(client);
  const sent: ClientMessage[] = [];
  let connections = 0;
  let message!: (bytes: Uint8Array) => void;
  client.connect((handlers) => {
    connections++;
    message = handlers.message;
    return { send: (bytes) => void sent.push(decodeClient(bytes)), close() {} };
  });
  return {
    client,
    sent,
    tell: (m: RelayMessage) => message(encode(m)),
    connections: () => connections,
  };
}
const nothing = { items: [], records: [], gone: [], levels: [] };
const whole = { upTo: "", isLast: true } as const;
const greeting = (head: number, from = 0) =>
  ({
    type: "sync",
    user: "me",
    history: "h",
    from,
    head,
    level: "edit",
    ...nothing,
    ...whole,
  }) as const;

describe("a relay's numbers", () => {
  test("that do not follow on from the last make the device start over, whichever message has them", () => {
    const { client, tell, connections } = scripted();
    tell(greeting(3));
    tell({ type: "updates", from: 5, head: 6, ...nothing });
    expect([connections(), client.seen]).toEqual([2, 3]);
    tell(greeting(3, 3));
    tell({ type: "ack", ref: 1, from: 4, head: 6, refused: [] });
    expect([connections(), client.seen]).toEqual([3, 3]);
    tell(greeting(3, 3));
    tell({ type: "whole", doc: PAGE, level: "edit", from: 4, head: 6, items: [], records: [] });
    expect([connections(), client.seen]).toEqual([4, 3]);
  });

  test("are taken as they are when it has lost what this device was told, and sent back with their history", () => {
    const { client, sent, tell } = scripted();
    client.seen = 53;
    client.history = "before";
    tell(greeting(3, 3));
    expect([client.seen, client.history]).toEqual([3, "h"]);
    tell({ type: "updates", from: 9, head: 9, ...nothing });
    expect(sent.at(-1)).toEqual({ type: "hello", history: "h", since: 3, model: 1, partly: null });
  });
});

test("a snapshot is not made while edits wait, and one that was asked for is made once none do", async () => {
  const { client, sent, tell } = scripted();
  tell(greeting(0));
  append(client.doc(PAGE), "typing");
  client.compact([PAGE]);
  tell({ type: "compact", docs: [PAGE] });
  await until(() => sent.some((m) => m.type === "push"), "the push");
  expect(sent.map((m) => m.type)).toEqual(["hello", "push"]);
  tell({ type: "ack", ref: 1, from: 0, head: 1, refused: [] });
  expect(sent.map((m) => m.type)).toEqual(["hello", "push", "snapshot"]);
});

test("a comment whose words do not open is shown without them, and the rest arrives", async () => {
  const { client, tell } = scripted();
  const bad = { op: "create", id: "bad", target: "t", payload: new Uint8Array([3, 0xff]) } as const;
  const record = { ...bad, doc: THREADS, seq: 1, author: "eve", level: "edit", time: 1 } as const;
  tell({ ...greeting(1), records: [record] });
  expect(client.state).toBe("online");
  expect(said(client)).toEqual([""]);
});

describe("a device's storage", () => {
  const stateOf = (text: string) => {
    const ydoc = new Y.Doc();
    fromFile(ydoc, "A", `${text}\n`);
    return Y.encodeStateAsUpdate(ydoc);
  };

  test("a file's text that came with a snapshot is not used once an update follows it", async () => {
    const storage = memoryStorage();
    const row = (id: string, update: Uint8Array) => ({ id, doc: PAGE, update, unsent: false });
    const add = [row("1", squeezeSnapshot(stateOf("One."), utf8.encode("stale")))];
    const none = { gone: [], drop: [], sent: [], items: [], records: [], levels: [], kept: [] };
    const change = { ...none, history: "h", restarts: true, seen: 1, partly: null };
    await storage.save({ ...change, add });
    expect((await SyncClient.open(storage)).note(PAGE)).toEqual(utf8.encode("stale"));
    await storage.save({ ...change, seen: 2, add: [row("2", wrap(stateOf("Two.")))] });
    expect((await SyncClient.open(storage)).note(PAGE)).toBeNull();
  });

  test("a save that failed is tried again by itself", async () => {
    const kept = memoryStorage();
    let tries = 0;
    const client = await SyncClient.open({
      load: () => kept.load(),
      save: (change) => (++tries === 1 ? Promise.reject(new Error("full")) : kept.save(change)),
    });
    append(client.doc(PAGE), "One.");
    await client.save().catch(() => {});
    await until(() => tries > 1, "another try");
  });
});

test("sealed bytes do not open as another document's", () => {
  const seal = aesSeal(new Uint8Array(32));
  expect(() => seal.open("b", seal.seal("a", utf8.encode("x")))).toThrow();
});
