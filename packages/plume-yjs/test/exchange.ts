// Two replicas of a page as the iOS app has them: the app's Y.Doc and the collab
// host's, with nothing but base64 between them. Shared by the Bun tests and the jsc smoke run, so
// nothing here may need more than the language.
import type { Block, Intent, Snapshot, Update } from "@lydie/plume";
// By path: the package's testing entry also loads Bun's test runner.
import { ReferenceView } from "@lydie/plume/testing/view";
import * as Y from "yjs";

import { decodeBase64, encodeBase64 } from "../src/base64";
import type { createCollabHost, YjsConfig, YjsOutput } from "../src/host";

export type Host = ReturnType<typeof createCollabHost>;
export const FROM_ENGINE = Symbol("the engine's replica");

type Opened = Snapshot & YjsOutput & { id: number };

// The host as the reference view needs a Session: every answer goes through JSON.
export class Embedder {
  readonly id: number;
  readonly opened: Opened;
  readonly view: ReferenceView;
  // What crossed, by direction, for asserting on.
  readonly sent: string[] = [];
  last: YjsOutput;
  online = true;
  onAwareness: (base64: string) => void = () => {};
  private toEngine: string[] = [];
  private toApp: string[] = [];
  private listener: (update: Update) => void = () => {};

  constructor(
    readonly host: Host,
    readonly app: Y.Doc,
    config: YjsConfig = {},
  ) {
    const state = encodeBase64(Y.encodeStateAsUpdate(app));
    this.opened = JSON.parse(
      host.openYjs(JSON.stringify({ state, mac: true, ...config })),
    ) as Opened;
    this.id = this.opened.id;
    this.last = this.opened;
    const session = {
      snapshot: () => this.opened,
      subscribe: (listener: (update: Update) => void) => {
        this.listener = listener;
        return () => {};
      },
      dispatch: (intent: Intent) => this.took(host.dispatch(this.id, JSON.stringify(intent))),
    };
    this.view = new ReferenceView(
      session as unknown as ConstructorParameters<typeof ReferenceView>[0],
    );
    this.took(JSON.stringify(this.opened));
    app.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_ENGINE) return;
      this.toEngine.push(encodeBase64(update));
      if (this.online) this.flush();
    });
  }

  // An answer to something the view did not ask for.
  receive(json: string) {
    this.listener(this.took(json));
  }

  // What waited while offline, each side's as one batch.
  flush() {
    if (this.toEngine.length)
      this.receive(this.host.applyUpdates(this.id, JSON.stringify(this.toEngine.splice(0))));
    for (const update of this.toApp.splice(0))
      Y.applyUpdate(this.app, decodeBase64(update), FROM_ENGINE);
  }

  // The view, the engine's blocks and the two documents agree.
  differences(): string | null {
    const { blocks } = JSON.parse(this.host.snapshot(this.id)) as { blocks: Block[] };
    if (JSON.stringify(blocks) !== JSON.stringify(this.view.blocks)) return "the view's blocks";
    const mine = new Y.Doc({ guid: "copy" });
    Y.applyUpdate(mine, decodeBase64(this.host.state(this.id)));
    const [a, b] = [mine, this.app].map((doc) =>
      JSON.stringify(structure(doc.getXmlFragment("default"))),
    );
    return this.online && a !== b ? "the two documents" : null;
  }

  private took(json: string): Update {
    const answer = JSON.parse(json) as Update & YjsOutput;
    this.last = answer;
    this.sent.push(...answer.yjs);
    this.toApp.push(...answer.yjs);
    for (const update of answer.awareness) this.onAwareness(update);
    if (this.online) {
      for (const update of this.toApp.splice(0))
        Y.applyUpdate(this.app, decodeBase64(update), FROM_ENGINE);
    }
    return answer;
  }
}

// By client id, as Yjs orders what two people put in one place at once. Each must have sent something.
export function byClient(engines: Embedder[]): Embedder[] {
  const client = ({ sent }: Embedder) =>
    Math.max(...Y.parseUpdateMeta(decodeBase64(sent.at(-1)!)).to.keys());
  return [...engines].sort((a, b) => client(a) - client(b));
}

// Six letters two people type in the page's first line, in an order in which Yjs 13.6.33 keeps the last ones back
// though it has them all (yjs#851). Only a third one, who gets them so, is stuck.
export function stuckUpdates(page: Y.Doc): Uint8Array[] {
  const people = [1, 2].map((client) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(page), "other");
    doc.clientID = client;
    return doc;
  });
  const made: Uint8Array[] = [];
  const waiting: Uint8Array[][] = [[], []];
  people.forEach((doc, index) =>
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "other") return;
      made.push(update);
      waiting[1 - index]!.push(update);
    }),
  );
  const type = (person: number, at: number, letter: string) => {
    const line = people[person]!.getXmlFragment("default").get(0) as Y.XmlElement;
    (line.get(0) as Y.XmlText).insert(at, letter);
  };
  const hear = (person: number) => {
    for (const update of waiting[person]!.splice(0))
      Y.applyUpdate(people[person]!, update, "other");
  };
  type(0, 0, "a");
  type(1, 0, "b");
  hear(1);
  type(1, 0, "c");
  hear(0);
  type(1, 2, "d");
  type(0, 0, "e");
  type(0, 4, "f");
  return [5, 2, 1, 0, 3, 4].map((index) => made[index]!);
}

// The Yjs layout as data: element names, attributes and children, and text as formatted runs.
export function structure(type: unknown): unknown {
  if (type instanceof Y.XmlText) {
    return (type.toDelta() as { insert: unknown }[]).map((op) =>
      op.insert instanceof Y.AbstractType ? { ...op, insert: structure(op.insert) } : op,
    );
  }
  if (type instanceof Y.XmlElement) {
    const attrs = type.getAttributes() as Record<string, unknown>;
    const sorted = Object.fromEntries(
      Object.keys(attrs)
        .sort()
        .map((name) => [name, attrs[name]]),
    );
    return { name: type.nodeName, attrs: sorted, children: type.toArray().map(structure) };
  }
  if (type instanceof Y.XmlFragment) return type.toArray().map(structure);
  return null;
}

export function randomizer(seed: number) {
  return (below: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % below;
  };
}

const TYPED = ["a", " ", "-", "x", "1", "é", "😀"];
// Not undo: Yjs's UndoManager can put text it brings back between neighbours that are in the
// other order (`redoItem`), which replicas then place differently. Rare, and as true of the web
// editor's undo; here it would be a test that fails now and then.
const COMMANDS = ["bold", "bulletList", "blockquote", "indent", "outdent", "heading"];

// Something a person does in the native view.
export function editView(view: ReferenceView, random: (below: number) => number) {
  const point = () => {
    const block = view.blocks[random(view.blocks.length)]!;
    let offset = random(block.text.length + 1);
    if (/[\udc00-\udfff]/.test(block.text[offset] ?? "")) offset--;
    return { block: block.key, offset };
  };
  const roll = random(100);
  const { anchor, head } = view.selection ?? {};
  if (roll < 20 || !anchor || !head) {
    const from = point();
    view.send({ type: "select", anchor: from, head: roll < 5 ? point() : from });
  } else if (roll < 60) {
    const text = TYPED[random(TYPED.length)]!;
    const caret = anchor.block === head.block && anchor.offset === head.offset;
    if (caret && !view.selection!.blocks && view.block(head.block).kind === "text") view.type(text);
    else view.send({ type: "edit", from: anchor, to: head, text, applied: false });
  } else if (roll < 70) view.send({ type: "split" });
  else if (roll < 82) {
    const direction = random(2) ? "backward" : "forward";
    view.send({ type: "delete", direction, unit: "character" });
  } else view.send({ type: "command", name: COMMANDS[random(COMMANDS.length)]! });
}

// Something another client's update does to the app's document: words in a text, a new
// paragraph, a block gone.
export function editFragment(fragment: Y.XmlFragment, random: (below: number) => number) {
  const texts: Y.XmlText[] = [];
  const visit = (type: Y.XmlFragment) => {
    for (const child of type.toArray()) {
      if (child instanceof Y.XmlText) texts.push(child);
      else if (child instanceof Y.XmlElement) visit(child);
    }
  };
  visit(fragment);
  const roll = random(10);
  const text = texts[random(texts.length || 1)];
  if (roll < 7 && text) {
    const plain = text.toString().length === text.length;
    // Not inside a surrogate pair, which no editor does either.
    text.insert(plain && random(2) ? 0 : text.length, TYPED[random(TYPED.length)]!);
  } else if (roll < 9 || fragment.length < 3) {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("From another client")]);
    fragment.insert(random(fragment.length + 1), [paragraph]);
  } else fragment.delete(random(fragment.length), 1);
}
