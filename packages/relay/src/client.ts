import * as Y from "yjs";

import { decodeRelay, encode } from "./protocol.ts";
import type { Item, Push, RelayMessage } from "./protocol.ts";
import { squeeze, squeezeSnapshot, unsqueeze } from "./seal.ts";
import type { Seal } from "./seal.ts";
import type { Link, Transport } from "./transport.ts";

export const REMOTE = Symbol("remote");

// Browsers have no setImmediate.
const later: (run: () => void) => void =
  typeof setImmediate === "function" ? (run) => setImmediate(run) : (run) => setTimeout(run, 0);

export type ClientState = "offline" | "connecting" | "online";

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

// A device's copy of the docs it may read, kept in step with the relay. A doc stays closed, as
// the bytes it arrived in, until something on the device opens it: ten thousand open Yjs
// documents are 300 MB, and most pages are never looked at in a session. Local changes queue
// while offline and are sent (merged per doc) once the relay has answered `hello`; a push not yet
// acknowledged when the connection drops is sent again, which Yjs makes harmless.
export class SyncClient {
  seen = 0;
  state: ClientState = "offline";
  // After a message's updates were applied.
  onRemote: ((docs: Set<string>) => void) | null = null;
  private readonly remoteListeners = new Set<(docs: ReadonlySet<string>) => void>();
  // Documents this device may no longer read; its copies are dropped first.
  onGone: ((docs: string[]) => void) | null = null;
  // Documents whose changes the relay refused: this device may not write them.
  onRefused: ((docs: string[]) => void) | null = null;
  onPresence: ((doc: string, author: string, state: Uint8Array) => void) | null = null;

  private open = new Map<string, Y.Doc>();
  private closed = new Map<string, Closed>();
  private pending = new Map<string, Uint8Array[]>();
  private inflight = new Map<number, Map<string, Uint8Array>>();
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

  // As `onRemote`, for any number of listeners.
  subscribe(listener: (docs: ReadonlySet<string>) => void): () => void {
    this.remoteListeners.add(listener);
    return () => this.remoteListeners.delete(listener);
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
      const updates = closed.updates;
      Y.applyUpdate(ydoc, updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates), REMOTE);
    }
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      const list = this.pending.get(id);
      if (list) list.push(update);
      else this.pending.set(id, [update]);
      this.scheduleFlush();
    });
    this.open.set(id, ydoc);
    return ydoc;
  }

  // Changes a doc without leaving it open: one that was closed is closed again.
  change<T>(id: string, fn: (ydoc: Y.Doc) => T): T {
    const wasOpen = this.open.has(id);
    const ydoc = this.doc(id);
    try {
      return fn(ydoc);
    } finally {
      if (!wasOpen) {
        this.open.delete(id);
        this.closed.set(id, { updates: [Y.encodeStateAsUpdate(ydoc)], note: null });
        ydoc.destroy();
      }
    }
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
    if (!ydoc || this.pending.has(id)) return;
    for (const items of this.inflight.values()) if (items.has(id)) return;
    this.closed.set(id, { updates: [Y.encodeStateAsUpdate(ydoc)], note: null });
    this.open.delete(id);
    ydoc.destroy();
  }

  connect(transport: Transport): void {
    if (this.link) return;
    this.transport = transport;
    this.state = "connecting";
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
    this.state = "offline";
    for (const items of this.inflight.values()) {
      for (const [doc, update] of items) {
        const list = this.pending.get(doc);
        if (list) list.unshift(update);
        else this.pending.set(doc, [update]);
      }
    }
    this.inflight.clear();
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
    const merged = new Map<string, Uint8Array>();
    for (const [doc, list] of this.pending) {
      merged.set(doc, list.length === 1 ? list[0]! : Y.mergeUpdates(list));
    }
    this.pending.clear();
    const ref = this.nextRef++;
    this.inflight.set(ref, merged);
    const items: Push[] = [...merged].map(([doc, update]) => ({
      doc,
      update: this.out(doc, squeeze(update)),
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
      const ydoc = this.open.get(doc);
      if (ydoc) {
        const updates = got.updates;
        Y.applyUpdate(ydoc, updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates), REMOTE);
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
    for (const listener of this.remoteListeners) listener(docs);
  }

  private drop(docs: string[]) {
    if (!docs.length) return;
    for (const doc of docs) {
      this.open.get(doc)?.destroy();
      this.open.delete(doc);
      this.closed.delete(doc);
      this.pending.delete(doc);
    }
    this.onGone?.(docs);
  }

  private receive(m: RelayMessage) {
    switch (m.type) {
      case "sync":
        this.drop(m.gone);
        this.apply(m.items);
        this.seen = Math.max(this.seen, m.head);
        this.state = "online";
        this.flush();
        break;
      case "updates":
        if (m.from !== this.seen) return this.resync();
        this.drop(m.gone);
        this.apply(m.items);
        this.seen = m.head;
        break;
      case "ack":
        if (m.from !== this.seen) return this.resync();
        this.inflight.delete(m.ref);
        this.seen = m.head;
        if (m.refused.length) this.onRefused?.(m.refused);
        break;
      case "compact":
        this.compact(m.docs);
        break;
      case "presence":
        this.onPresence?.(m.doc, m.author, this.seal ? this.seal.open(m.doc, m.state) : m.state);
        break;
    }
    if (this.idle) for (const w of this.waiters.splice(0)) w();
  }

  // Sends the relay a snapshot of each doc as this device holds it, to replace the updates the
  // device has seen. The relay asks for these; a device may also offer them. A closed doc is
  // opened for it and closed again.
  compact(docs: Iterable<string>): void {
    if (this.state !== "online" || this.pending.size || this.inflight.size) return;
    for (const doc of docs) {
      if (!this.has(doc)) continue;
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
