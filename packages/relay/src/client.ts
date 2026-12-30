import * as Y from "yjs";

import { decodeRelay, encode } from "./protocol.ts";
import type { Item, Push, RelayMessage } from "./protocol.ts";
import { squeeze, squeezeSnapshot, unsqueeze } from "./seal.ts";
import type { Seal } from "./seal.ts";
import { Saver } from "./storage.ts";
import type { StoredRow, SyncStorage } from "./storage.ts";
import type { Link, Transport } from "./transport.ts";

export const REMOTE = Symbol("remote");

// Browsers have no setImmediate.
const later: (run: () => void) => void =
  typeof setImmediate === "function" ? (run) => setImmediate(run) : (run) => setTimeout(run, 0);

export type ClientState = "offline" | "connecting" | "online";

export type ClientEvent =
  | { type: "state"; state: ClientState }
  // Updates from the relay were applied.
  | { type: "remote"; docs: ReadonlySet<string> }
  // What is unsent or refused changed.
  | { type: "unsent"; docs: ReadonlySet<string> }
  | { type: "gone"; docs: readonly string[] }
  | { type: "presence"; doc: string; author: string; state: Uint8Array };

export type ClientOptions = {
  // Updates are sealed before they leave and opened when they arrive. Without one they travel
  // as they are.
  seal?: Seal;
  // What this device puts beside a snapshot it makes of a doc (for a page: its file's text).
  note?: (doc: string, ydoc: Y.Doc) => Uint8Array | null;
};

// A doc this device holds but has not opened: the updates it was sent, as bytes. `note` is the
// one its snapshot came with, for as long as nothing arrived after that snapshot.
type Closed = { updates: Uint8Array[]; note: Uint8Array | null };

// A local change the relay has not taken. `row` is where it is stored, once it is.
export type Edit = { update: Uint8Array; row: StoredRow | null; sent: boolean };

const merge = (updates: Uint8Array[]) =>
  updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);

// A device's copy of the docs it may read, kept in step with the relay. A doc stays closed, as
// the bytes it arrived in, until something on the device opens it: ten thousand open Yjs
// documents are 300 MB, and most pages are never looked at in a session. Local changes queue
// while offline and are sent (merged per doc) once the relay has answered `hello`; a push not yet
// acknowledged when the connection drops is sent again, which Yjs makes harmless.
export class SyncClient {
  seen = 0;
  // After a message's updates were applied.
  onRemote: ((docs: Set<string>) => void) | null = null;
  // Documents this device may no longer read; its copies are dropped first.
  onGone: ((docs: string[]) => void) | null = null;
  // Documents whose changes the relay refused: this device may not write them.
  onRefused: ((docs: string[]) => void) | null = null;
  onPresence: ((doc: string, author: string, state: Uint8Array) => void) | null = null;

  private open = new Map<string, Y.Doc>();
  private closed = new Map<string, Closed>();
  private current: ClientState = "offline";
  private pending = new Map<string, Edit[]>();
  private inflight = new Map<number, Map<string, Edit[]>>();
  // Changes the relay refused. Later ones build on them, so they are kept, and tried again with the
  // next change or connection: access may have been given since.
  private held = new Map<string, Edit[]>();
  private denied = new Set<string>();
  private listeners = new Set<(event: ClientEvent) => void>();
  private saver: Saver | null = null;
  private link: Link | null = null;
  private transport: Transport | null = null;
  private nextRef = 1;
  private flushing = false;
  private waiters: (() => void)[] = [];
  private readonly seal: Seal | null;
  private readonly noteOf: ClientOptions["note"];

  constructor(options: ClientOptions = {}) {
    this.seal = options.seal ?? null;
    this.noteOf = options.note;
  }

  // A client that starts from what `storage` holds and keeps it up to date.
  static async open(storage: SyncStorage, options: ClientOptions = {}): Promise<SyncClient> {
    const client = new SyncClient(options);
    const { seen, updates } = await storage.load();
    client.seen = seen;
    for (const { id, doc, update, unsent, note } of updates) {
      const closed = client.closed.get(doc);
      if (closed) {
        closed.updates.push(update);
        closed.note = null;
      } else {
        client.closed.set(doc, { updates: [update], note: note ?? null });
      }
      if (unsent) add(client.pending, doc, [{ update, row: { id, left: 1 }, sent: false }]);
    }
    client.saver = new Saver(storage, () => client.seen);
    return client;
  }

  get state(): ClientState {
    return this.current;
  }

  private enter(state: ClientState) {
    if (this.current === state) return;
    this.current = state;
    this.tell({ type: "state", state });
  }

  subscribe(listener: (event: ClientEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private tell(event: ClientEvent) {
    for (const listener of [...this.listeners]) listener(event);
  }

  // How many local changes to a doc the relay has not taken.
  unsent(id: string): number {
    let count = (this.pending.get(id)?.length ?? 0) + (this.held.get(id)?.length ?? 0);
    for (const items of this.inflight.values()) count += items.get(id)?.length ?? 0;
    return count;
  }

  // The relay refused this device's last change to the doc.
  refused(id: string): boolean {
    return this.denied.has(id);
  }

  // Resolves when everything so far is stored; at once without a storage.
  save(): Promise<void> {
    return this.saver?.flush() ?? Promise.resolve();
  }

  private out(doc: string, bytes: Uint8Array): Uint8Array {
    return this.seal ? this.seal.seal(doc, bytes) : bytes;
  }

  // Every doc this device holds, open or not.
  ids(): string[] {
    return [...new Set([...this.open.keys(), ...this.closed.keys()])];
  }

  has(id: string): boolean {
    return this.open.has(id) || this.closed.has(id);
  }

  get openCount(): number {
    return this.open.size;
  }

  // The doc, opened if it was not. A doc this device does not hold yet starts empty.
  doc(id: string): Y.Doc {
    let ydoc = this.open.get(id);
    if (ydoc) return ydoc;
    ydoc = new Y.Doc({ gc: true });
    const closed = this.closed.get(id);
    if (closed) {
      this.closed.delete(id);
      Y.applyUpdate(ydoc, merge(closed.updates), REMOTE);
    }
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      const edit: Edit = { update, row: null, sent: false };
      this.retry(id);
      add(this.pending, id, [edit]);
      this.saver?.edited(id, edit);
      this.scheduleFlush();
      this.tell({ type: "unsent", docs: new Set([id]) });
    });
    this.open.set(id, ydoc);
    return ydoc;
  }

  // A closed doc's note, when it still describes the doc; otherwise null (open it instead).
  note(id: string): Uint8Array | null {
    return this.closed.get(id)?.note ?? null;
  }

  // A closed doc's state as one update, without opening it here.
  bytes(id: string): Uint8Array | null {
    const closed = this.closed.get(id);
    if (!closed) return null;
    if (closed.updates.length > 1) closed.updates = [Y.mergeUpdates(closed.updates)];
    return closed.updates[0] ?? null;
  }

  // Closes an open doc with nothing left to send, keeping its bytes.
  close(id: string): void {
    const ydoc = this.open.get(id);
    if (!ydoc || this.unsent(id)) return;
    this.closed.set(id, { updates: [Y.encodeStateAsUpdate(ydoc)], note: null });
    this.open.delete(id);
    ydoc.destroy();
  }

  connect(transport: Transport): void {
    if (this.link) return;
    this.transport = transport;
    this.enter("connecting");
    const link = transport({
      message: (bytes) => {
        if (this.link === link) this.receive(decodeRelay(bytes));
      },
      close: () => {
        if (this.link === link) this.dropped();
      },
    });
    this.link = link;
    link.send(encode({ type: "hello", since: this.seen }));
  }

  disconnect(): void {
    const link = this.link;
    if (!link) return;
    this.dropped();
    link.close();
  }

  private dropped() {
    this.link = null;
    const waiting = this.pending;
    this.pending = new Map();
    for (const items of this.inflight.values()) {
      for (const [doc, edits] of items) add(this.pending, doc, edits);
    }
    this.inflight.clear();
    for (const [doc, edits] of waiting) add(this.pending, doc, edits);
    this.enter("offline");
  }

  presence(doc: string, state: Uint8Array): void {
    if (this.state !== "online") return;
    this.link?.send(encode({ type: "presence", doc, state: this.out(doc, state) }));
  }

  private scheduleFlush() {
    if (this.flushing || this.state !== "online") return;
    this.flushing = true;
    later(() => {
      this.flushing = false;
      this.flush();
    });
  }

  private flush() {
    if (this.state !== "online" || !this.link || !this.pending.size) return;
    const sending = this.pending;
    this.pending = new Map();
    const ref = this.nextRef++;
    this.inflight.set(ref, sending);
    const items: Push[] = [...sending].map(([doc, edits]) => ({
      doc,
      update: this.out(doc, squeeze(merge(edits.map(({ update }) => update)))),
    }));
    this.link.send(encode({ type: "push", ref, items }));
  }

  private apply(items: Item[]) {
    const byDoc = new Map<string, { updates: Uint8Array[]; note: Uint8Array | null }>();
    for (const item of items) {
      const sealed = this.seal ? this.seal.open(item.doc, item.update) : item.update;
      const { update, note } = unsqueeze(sealed);
      const got = byDoc.get(item.doc);
      if (got) {
        got.updates.push(update);
        got.note = null;
      } else {
        byDoc.set(item.doc, { updates: [update], note });
      }
    }
    for (const [doc, got] of byDoc) {
      this.saver?.received(doc, got.updates, this.has(doc) ? null : got.note);
      const ydoc = this.open.get(doc);
      if (ydoc) {
        Y.applyUpdate(ydoc, merge(got.updates), REMOTE);
        continue;
      }
      const closed = this.closed.get(doc);
      if (closed) {
        closed.updates.push(...got.updates);
        closed.note = null;
      } else {
        this.closed.set(doc, { updates: got.updates, note: got.note });
      }
    }
    if (!byDoc.size) return;
    const docs = new Set(byDoc.keys());
    this.onRemote?.(docs);
    this.tell({ type: "remote", docs });
  }

  private drop(docs: string[]) {
    if (!docs.length) return;
    for (const doc of docs) {
      const ydoc = this.open.get(doc);
      this.open.delete(doc);
      this.closed.delete(doc);
      this.pending.delete(doc);
      this.held.delete(doc);
      this.denied.delete(doc);
      for (const items of this.inflight.values()) items.delete(doc);
      this.saver?.gone(doc);
      ydoc?.destroy();
    }
    this.onGone?.(docs);
    this.tell({ type: "gone", docs });
  }

  private receive(m: RelayMessage) {
    switch (m.type) {
      case "sync":
        this.drop(m.gone);
        this.apply(m.items);
        this.reached(Math.max(this.seen, m.head));
        for (const doc of [...this.held.keys()]) this.retry(doc);
        this.enter("online");
        this.flush();
        break;
      case "updates":
        if (m.from !== this.seen) return this.resync();
        this.drop(m.gone);
        this.apply(m.items);
        this.reached(m.head);
        break;
      case "ack":
        if (m.from !== this.seen) return this.resync();
        this.settle(m.ref, m.refused);
        this.reached(m.head);
        if (m.refused.length) this.onRefused?.(m.refused);
        break;
      case "compact":
        this.compact(m.docs);
        break;
      case "presence": {
        const state = this.seal ? this.seal.open(m.doc, m.state) : m.state;
        this.onPresence?.(m.doc, m.author, state);
        this.tell({ type: "presence", doc: m.doc, author: m.author, state });
        break;
      }
    }
    if (this.idle) for (const w of this.waiters.splice(0)) w();
  }

  private reached(head: number) {
    if (head === this.seen) return;
    this.seen = head;
    this.saver?.moved();
  }

  // Puts what was refused back in front of what waits to be sent.
  private retry(doc: string) {
    const held = this.held.get(doc);
    if (!held) return;
    this.held.delete(doc);
    this.pending.set(doc, [...held, ...(this.pending.get(doc) ?? [])]);
  }

  private settle(ref: number, refused: string[]) {
    const items = this.inflight.get(ref);
    this.inflight.delete(ref);
    if (!items?.size) return;
    for (const [doc, edits] of items) {
      if (refused.includes(doc)) {
        add(this.held, doc, edits);
        this.denied.add(doc);
        if (this.pending.has(doc)) this.retry(doc);
      } else {
        this.denied.delete(doc);
        this.saver?.sent(edits);
        this.retry(doc);
      }
    }
    this.tell({ type: "unsent", docs: new Set(items.keys()) });
    if (this.pending.size) this.scheduleFlush();
  }

  // Sends the relay a snapshot of each doc as this device holds it, to replace the updates the
  // device has seen. The relay asks for these; a device may also offer them. A closed doc is
  // opened for it and closed again.
  compact(docs: Iterable<string>): void {
    if (this.state !== "online" || this.pending.size || this.inflight.size) return;
    for (const doc of docs) {
      if (!this.has(doc) || this.unsent(doc)) continue;
      const wasOpen = this.open.has(doc);
      const ydoc = this.doc(doc);
      const state = Y.encodeStateAsUpdate(ydoc);
      const note = this.noteOf?.(doc, ydoc) ?? null;
      this.link?.send(
        encode({
          type: "snapshot",
          doc,
          covers: this.seen,
          state: this.out(doc, note ? squeezeSnapshot(state, note) : squeeze(state)),
        }),
      );
      if (!wasOpen) {
        this.open.delete(doc);
        this.closed.set(doc, { updates: [state], note });
        ydoc.destroy();
      }
    }
  }

  // The relay's numbers do not follow this device's: start over from what it has.
  private resync() {
    const transport = this.transport;
    this.disconnect();
    if (transport) this.connect(transport);
  }

  get idle(): boolean {
    return this.state === "online" && !this.pending.size && !this.inflight.size;
  }

  // Resolves once online with nothing waiting to be sent or acknowledged.
  whenIdle(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

function add(to: Map<string, Edit[]>, doc: string, edits: Edit[]) {
  const list = to.get(doc);
  if (list) list.push(...edits);
  else to.set(doc, [...edits]);
}
