// The phone's two documents of one page: the app's and the replica the native view edits, here the Rust
// engine's, with the app's own relay (`packages/sync/src/pages/relay.ts`) between them.
import { afterEach, expect, test } from "bun:test";

import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { nativePlume } from "./intents";
import type { PlumeEngine } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { mixSeed, Random } from "./random";

// As the relay has them. Not imported: its package is checked with the DOM's types, and this one without.
type ReplicaAnswer = {
  yjs: string[];
  awareness: string[];
  editable: boolean;
  reason: string | null;
  gap: boolean;
};
type Replica = {
  open(config: object): Promise<ReplicaAnswer>;
  applyUpdates(updates: string[]): Promise<ReplicaAnswer>;
  applyAwareness(update: string): Promise<ReplicaAnswer>;
  tick(): Promise<ReplicaAnswer>;
  stateVector(): Promise<string>;
  state(vector: string): Promise<string>;
  close(): Promise<ReplicaAnswer>;
};
type Relay = {
  state(): { kind: string };
  received(answer: ReplicaAnswer): void;
  setEditable(editable: boolean): void;
  flush(): Promise<void>;
  close(): Promise<void>;
};
const relayFile: string = "../../sync/src/pages/relay";
const { createRelay } = (await import(relayFile)) as { createRelay(options: object): Relay };

type Block = { key: string; text: string; kind: string };
type Opened = ReplicaAnswer & { id: number; blocks: Block[] };

const engine: PlumeEngine = nativePlume(nativeEngine(requireLibrary()));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const words = (doc: Y.Doc) =>
  (doc.getXmlFragment("default").toArray() as Y.XmlElement[]).map((line) =>
    (line.toArray() as Y.XmlText[]).map((text) => text.toJSON()).join(""),
  );
const line = (text: string) => {
  const made = new Y.XmlElement("paragraph");
  made.insert(0, [new Y.XmlText(text)]);
  return made;
};
const page = (...lines: string[]) => {
  const doc = new Y.Doc();
  doc.getXmlFragment("default").insert(0, lines.map(line));
  return doc;
};

// The native side: each call takes its time, and what the person types answers at once.
class Phone {
  id = 0;
  opens: { editable: boolean; blocks: Block[]; yjs: string[] }[] = [];
  busy = 0;
  relay: Relay | null = null;
  private next = 1;

  constructor(private random: Random) {}

  private call(method: string, ...args: (string | string[] | object)[]): ReplicaAnswer {
    const answer = JSON.parse(
      engine.call(method, this.id, ...(args as never[])),
    ) as ReplicaAnswer & {
      error?: string;
      message?: string;
    };
    if (answer.error) throw new Error(`${method}: ${answer.message}`);
    return answer;
  }

  private async turn<T>(run: () => T): Promise<T> {
    expect(++this.busy).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, this.random.int(3)));
    try {
      return run();
    } finally {
      this.busy--;
    }
  }

  readonly replica: Replica = {
    open: (config) =>
      this.turn(() => {
        const client = 1000 + this.random.int(1e6) * 10 + this.next++;
        const text = engine.open("lydie", { ...config, client, mac: false }, { client });
        const { id, ...answer } = JSON.parse(text) as Opened;
        if (!id) throw new Error(text);
        this.id = id;
        this.opens.push({ editable: answer.editable, blocks: answer.blocks, yjs: answer.yjs });
        return answer;
      }),
    applyUpdates: (updates) => this.turn(() => this.call("applyUpdates", updates)),
    applyAwareness: (update) => this.turn(() => this.call("applyAwareness", update)),
    tick: () => this.turn(() => this.call("tick")),
    stateVector: () => this.turn(() => engine.call("stateVector", this.id)),
    state: (vector) => this.turn(() => engine.call("state", this.id, vector)),
    close: () =>
      this.turn(() => {
        const answer = JSON.parse(engine.close(this.id) as string) as ReplicaAnswer;
        this.id = 0;
        return answer;
      }),
  };

  blocks(): Block[] {
    return (JSON.parse(engine.call("snapshot", this.id)) as { blocks: Block[] }).blocks;
  }

  // `lost`: the event with the answer never reaches the app. A key whose event is lost between the relay's
  // last look at a replica and its end is lost with it, so then none is.
  type(text: string, lost = false): boolean {
    if (!this.id) return false;
    const blocks = JSON.parse(engine.call("blocks", this.id)) as Block[];
    const block = this.random.pick(blocks);
    const at = { block: block.key, offset: this.random.int(block.text.length + 1) };
    const intent = { type: "edit", from: at, to: at, text, applied: false };
    const answer = this.call("dispatch", intent) as ReplicaAnswer & { handled: boolean };
    if (!lost || this.busy) this.relay!.received(answer);
    return answer.handled;
  }
}

function join(doc: Y.Doc, seed: number, editable = true, stored?: Promise<Uint8Array[]>) {
  const phone = new Phone(new Random(seed));
  const awareness = new Awareness(doc);
  const relay = createRelay({
    ydoc: doc,
    awareness,
    user: { name: "Maya", color: "#0090ff" },
    replica: phone.replica,
    editable,
    ...(stored ? { stored } : {}),
    onChange() {},
  });
  phone.relay = relay;
  cleanups.push(async () => {
    await relay.close();
    awareness.destroy();
    doc.destroy();
  });
  return { phone, relay, awareness };
}

const rest = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(is: () => boolean, what: string) {
  for (let i = 0; i < 2000; i++) {
    if (is()) return;
    await rest();
  }
  throw new Error(`Waited for ${what}`);
}
const isOpen = (relay: Relay) => relay.state().kind === "open";
const same = (a: Y.Doc, state: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(Buffer.from(state, "base64")));
  return JSON.stringify(words(doc)) === JSON.stringify(words(a));
};

test("a replica opened on an empty page writes nothing, and takes the page when it comes", async () => {
  const doc = new Y.Doc();
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  const { phone, relay } = join(doc, 1);
  await until(() => isOpen(relay), "the replica");
  await relay.flush();
  expect(phone.opens[0]!.yjs).toEqual([]);
  expect(updates).toEqual([]);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(page("First", "Second")));
  await until(() => phone.blocks().some(({ text }) => text === "Second"), "the page");
  expect(words(doc)).toEqual(["First", "Second"]);
});

test("a page that is only read is never written to, whatever the person does", async () => {
  const doc = page("First", "Second");
  const { phone, relay } = join(doc, 2, false);
  await until(() => isOpen(relay), "the replica");
  let mine = 0;
  doc.on("update", () => mine++);
  for (let i = 0; i < 20; i++) expect(phone.type("x")).toBe(false);
  await relay.flush();
  expect(mine).toBe(0);
  doc.getXmlFragment("default").insert(2, [line("Third")]);
  await until(() => phone.blocks().length > 2, "what the others write");
  expect(words(doc)).toEqual(["First", "Second", "Third"]);

  relay.setEditable(true);
  await until(() => phone.opens.length === 2 && isOpen(relay), "the page to be opened again");
  await until(() => phone.type("typed"), "a key");
  await relay.flush();
  expect(words(doc).join("")).toContain("typed");
});

test("the last key is not lost: with its event, without it, and with the page closed at once", async () => {
  for (const [index, lost] of [false, true, true].entries()) {
    const doc = page("First");
    const { phone, relay } = join(doc, 10 + index);
    await until(() => isOpen(relay), "the replica");
    for (const char of "abc") phone.type(char, lost);
    if (index === 1) await relay.flush();
    else await relay.close();
    expect(words(doc).join("")).toHaveLength("Firstabc".length);
  }
});

test("the updates a phone stored open the page, and what they lack comes after", async () => {
  const doc = page("First");
  const stored = [Y.encodeStateAsUpdate(doc)];
  doc.getXmlFragment("default").insert(1, [line("Later")]);
  const { phone, relay } = join(doc, 3, true, Promise.resolve(stored));
  await until(() => isOpen(relay), "the replica");
  expect(phone.opens[0]!.blocks.map(({ text }) => text)).toEqual(["First"]);
  await until(() => phone.blocks().some(({ text }) => text === "Later"), "what came later");
  expect(words(doc)).toEqual(["First", "Later"]);
});

test("typed on both sides with events lost, the two documents end as one", async () => {
  for (let i = 0; i < 25; i++) {
    const random = new Random(mixSeed(77, i));
    const doc = page("First", "Second", "Third");
    const server = new Y.Doc();
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
    const { phone, relay } = join(doc, mixSeed(78, i));
    let typed = 0;
    let theirs = 0;
    for (let step = 0; step < 60; step++) {
      const roll = random.int(10);
      if (roll < 5) typed += Number(phone.type("p", random.chance(0.2)));
      else if (roll < 8) {
        const lines = server.getXmlFragment("default").toArray() as Y.XmlElement[];
        const text = random.pick(lines).get(0) as Y.XmlText | undefined;
        if (text) {
          text.insert(random.int(text.length + 1), "s");
          theirs++;
        }
        if (random.chance(0.6)) Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
      } else if (roll === 8) await rest(random.int(4));
      else relay.setEditable(random.chance(0.8));
    }
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    relay.setEditable(true);
    await until(() => isOpen(relay), "the replica");
    await relay.flush();
    await rest(5);
    await relay.flush();
    await until(() => same(doc, engine.call("state", phone.id)), `one page, round ${i}`);
    const all = words(doc).join("");
    expect([all.split("p").length - 1, all.split("s").length - 1]).toEqual([typed, theirs + 1]);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
    expect(words(server)).toEqual(words(doc));
  }
}, 60_000);

test("the person is seen where they are by the others, and is gone when the page closes", async () => {
  const doc = page("First");
  const { phone, relay, awareness } = join(doc, 5);
  await until(() => isOpen(relay), "the replica");
  const others = () =>
    [...awareness.getStates()].filter(([client]) => client !== awareness.clientID);
  expect(others()[0]![1].user).toEqual({ name: "Maya", color: "#0090ff" });
  relay.received(JSON.parse(engine.call("setFocused", phone.id, true)) as ReplicaAnswer);
  phone.type("x");
  const cursor = others()[0]![1].cursor as { head: unknown };
  const at = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(cursor.head),
    doc,
  )!;
  expect((at.type as Y.XmlText).toJSON()).toContain("x");
  await relay.close();
  expect(others()).toEqual([]);
});
