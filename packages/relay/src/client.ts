import * as Y from "yjs";

import { kindOf } from "./kinds.ts";
import { mayChange, redact } from "./log.ts";
import type { LogDraft, LogRecord } from "./log.ts";
import { decodeRelay, encode } from "./protocol.ts";
import type { DraftItem, Item, Reason, RecordItem, Refused, RelayMessage } from "./protocol.ts";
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
  // The highest document model this app can write (1 when left out).
  model?: number;
};

// What the relay did not take and this device no longer has.
// - document: `lost` is the updates that had not been stored, `state` the document as it was here
//   with them in it, enough to keep as a conflict copy;
// - record: a log record.
export type Refusal =
  | { kind: "document"; doc: string; reason: Reason; lost: Uint8Array; state: Uint8Array }
  | { kind: "record"; doc: string; reason: Reason; draft: LogDraft };

// Local changes waiting to be sent or acknowledged, in one push.
type Batch = {
  atomic: boolean;
  docs: Map<string, Uint8Array[]>;
  records: DraftItem[];
  models: Map<string, number>;
};

const newBatch = (atomic: boolean): Batch => ({
  atomic,
  docs: new Map(),
  records: [],
  models: new Map(),
});

const isEmpty = (b: Batch) => !b.docs.size && !b.records.length && !b.models.size;

const documentsOf = (b: Batch) => [...b.docs.keys(), ...b.models.keys()];

function addTo(batch: Batch, doc: string, updates: Uint8Array[]) {
  const list = batch.docs.get(doc);
  if (list) list.push(...updates);
  else batch.docs.set(doc, [...updates]);
}

const merge = (updates: Uint8Array[]) =>
  updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

// The header is sealed with the payload's text beside it, so a relay cannot pass one comment's
// words off as another's.
const recordContext = (doc: string, d: LogDraft) => [doc, d.op, d.id, d.target].join("\n");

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
  // Documents this device may no longer read; its copies are dropped first.
  onGone: ((docs: string[]) => void) | null = null;
  // Changes the relay refused, or that were waiting when access was lost. The device's copy of a
  // refused document is dropped and asked for again, since an edit cannot be taken out of a Yjs
  // document.
  onRefused: ((refusals: Refusal[]) => void) | null = null;
  // Documents whose copy was replaced by the relay's: a Y.Doc from `doc(id)` is dead, ask again.
  onReload: ((docs: string[]) => void) | null = null;
  // Documents in a newer model than this app writes: readable, but every change is refused.
  onTooOld: ((docs: string[]) => void) | null = null;
  onSnapshotRefused: ((doc: string, reason: Reason) => void) | null = null;
  // The relay is about to hang up, and why. What was not acknowledged is kept.
  onStopped: ((reason: Reason) => void) | null = null;
  onPresence: ((doc: string, author: string, state: Uint8Array) => void) | null = null;

  private open = new Map<string, Y.Doc>();
  private closed = new Map<string, Closed>();
  private logs = new Map<string, LogRecord[]>();
  private queue: Batch[] = [];
  private grouping: Batch | null = null;
  private inflight = new Map<number, Batch>();
  // Documents asked for whole, whose answer has not come.
  private wanted = new Set<string>();
  // Documents the relay asked a snapshot of, made once nothing is waiting to be sent.
  private due = new Set<string>();
  private newer = new Map<string, number>();
  private link: Link | null = null;
  private transport: Transport | null = null;
  private nextRef = 1;
  private flushing = false;
  private waiters: (() => void)[] = [];
  private readonly seal: Seal | null;
  private readonly noteOf: ClientOptions["note"];
  private readonly model: number;

  constructor(options: ClientOptions = {}) {
    this.seal = options.seal ?? null;
    this.noteOf = options.note;
    this.model = options.model ?? 1;
  }

  private out(doc: string, bytes: Uint8Array): Uint8Array {
    return this.seal ? this.seal.seal(doc, bytes) : bytes;
  }

  // Every Yjs doc this device holds, open or not. Logs are not among them.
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
    if (kindOf(id)?.log) throw new Error(`${id} is a log`);
    ydoc = new Y.Doc({ gc: true });
    const closed = this.closed.get(id);
    if (closed) {
      this.closed.delete(id);
      if (closed.updates.length) Y.applyUpdate(ydoc, merge(closed.updates), REMOTE);
    }
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      addTo(this.batch(), id, [update]);
      this.scheduleFlush();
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
    if (!ydoc || this.waiting(id).length) return;
    this.closed.set(id, { updates: [Y.encodeStateAsUpdate(ydoc)], note: null });
    this.open.delete(id);
    ydoc.destroy();
  }

  // A log's records as the relay stored them, in order.
  records(id: string): readonly LogRecord[] {
    return this.logs.get(id) ?? [];
  }

  // Records of a log that the relay has not stored yet.
  unsent(id: string): LogDraft[] {
    const stored = new Set(this.records(id).map((r) => r.id));
    return [...this.inflight.values(), ...this.queue]
      .flatMap((b) => b.records)
      .filter((d) => d.doc === id && !stored.has(d.id));
  }

  // Adds a record to a log and returns its id (for "create", the comment's).
  append(id: string, record: Omit<LogDraft, "id" | "payload"> & Partial<LogDraft>): string {
    if (!kindOf(id)?.log) throw new Error(`${id} is not a log`);
    const { op, target, payload = new Uint8Array() } = record;
    const draft = { doc: id, op, id: record.id ?? newId(), target, payload };
    this.batch().records.push(draft);
    this.scheduleFlush();
    return draft.id;
  }

  // Changes made in `run`, across any number of documents, are stored all or not at all.
  atomic<T>(run: () => T): T {
    if (this.grouping) return run();
    const batch = newBatch(true);
    this.queue.push(batch);
    this.grouping = batch;
    try {
      return run();
    } finally {
      this.grouping = null;
      if (isEmpty(batch)) this.queue.splice(this.queue.indexOf(batch), 1);
      else this.scheduleFlush();
    }
  }

  // Says that a document needs at least `model` to be written, before writing it that way.
  raise(id: string, model: number): void {
    if (model > this.model) throw new Error(`this device writes model ${this.model}`);
    const { models } = this.batch();
    models.set(id, Math.max(model, models.get(id) ?? 0));
    this.scheduleFlush();
  }

  // The model a document needs when this app is too old to write it, or null.
  tooOldFor(id: string): number | null {
    return this.newer.get(id) ?? null;
  }

  private batch(): Batch {
    if (this.grouping) return this.grouping;
    const last = this.queue.at(-1);
    if (last && !last.atomic) return last;
    const batch = newBatch(false);
    this.queue.push(batch);
    return batch;
  }

  private waiting(id: string): Uint8Array[] {
    return [...this.inflight.values(), ...this.queue].flatMap((b) => b.docs.get(id) ?? []);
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
    link.send(encode({ type: "hello", since: this.seen, model: this.model }));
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
    const waiting = [...this.inflight.values(), ...this.queue];
    this.inflight.clear();
    this.due.clear();
    this.queue = [];
    for (const batch of waiting) {
      const last = this.queue.at(-1);
      if (!last || last.atomic || batch.atomic) {
        this.queue.push(batch);
        continue;
      }
      for (const [doc, updates] of batch.docs) addTo(last, doc, updates);
      last.records.push(...batch.records);
      for (const [doc, model] of batch.models) {
        last.models.set(doc, Math.max(model, last.models.get(doc) ?? 0));
      }
    }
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
    if (this.state !== "online" || !this.link) return;
    for (const batch of this.queue.splice(0)) {
      for (const [doc, updates] of batch.docs) batch.docs.set(doc, [merge(updates)]);
      const ref = this.nextRef++;
      this.inflight.set(ref, batch);
      this.link.send(
        encode({
          type: "push",
          ref,
          atomic: batch.atomic,
          items: [...batch.docs].map(([doc, [update]]) => ({
            doc,
            update: this.out(doc, squeeze(update!)),
          })),
          records: batch.records.map((d) => ({
            ...d,
            payload: d.payload.byteLength
              ? this.out(recordContext(d.doc, d), squeeze(d.payload))
              : d.payload,
          })),
          models: [...batch.models].map(([doc, model]) => ({ doc, model })),
        }),
      );
    }
  }

  private read(item: Item): { update: Uint8Array; note: Uint8Array | null } {
    return unsqueeze(this.seal ? this.seal.open(item.doc, item.update) : item.update);
  }

  private apply(items: Item[], records: RecordItem[]) {
    const byDoc = new Map<string, Closed>();
    for (const item of items) {
      // The whole document is on its way and has this in it.
      if (this.wanted.has(item.doc)) continue;
      const { update, note } = this.read(item);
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
        Y.applyUpdate(ydoc, merge(got.updates), REMOTE);
        continue;
      }
      const closed = this.closed.get(doc);
      if (closed) {
        closed.updates.push(...got.updates);
        closed.note = null;
      } else {
        this.closed.set(doc, got);
      }
    }
    const changed = new Set(byDoc.keys());
    for (const record of records) {
      this.store(record);
      changed.add(record.doc);
    }
    if (changed.size) this.onRemote?.(changed);
  }

  private store({ doc, ...record }: RecordItem) {
    let log = this.logs.get(doc);
    if (!log) this.logs.set(doc, (log = []));
    if (record.seq <= (log.at(-1)?.seq ?? 0)) return;
    log.push(record);
    if (record.payload.byteLength) {
      // Anyone who may comment can send bytes that do not open; they must not stop the rest.
      try {
        const context = recordContext(doc, record);
        const sealed = record.payload;
        record.payload = unsqueeze(this.seal ? this.seal.open(context, sealed) : sealed).update;
      } catch {
        record.payload = new Uint8Array();
      }
    }
    if (record.op === "delete") {
      const comment = log.find((r) => r.op === "create" && r.id === record.target);
      if (comment && mayChange("delete", record, comment)) redact(log, comment.id);
    }
  }

  private forget(doc: string) {
    this.open.get(doc)?.destroy();
    this.open.delete(doc);
    this.closed.delete(doc);
    this.logs.delete(doc);
  }

  // Takes everything waiting for these documents out of what is to be sent, and drops this
  // device's copies. An all-or-nothing change that has not left yet cannot go without its part
  // for one of them, so its other documents join them.
  private lose(reasons: Map<string, Reason>): Refusal[] {
    const refusals: Refusal[] = [];
    const lost = new Map<string, Uint8Array[]>();
    const takeRecords = (batch: Batch, taken: (d: DraftItem) => boolean, reason?: Reason) => {
      for (const { doc, ...draft } of batch.records.filter(taken)) {
        refusals.push({ kind: "record", doc, reason: reason ?? reasons.get(doc)!, draft });
      }
      batch.records = batch.records.filter((d) => !taken(d));
    };
    for (;;) {
      const split = this.queue.find(
        (b) =>
          b.atomic &&
          (documentsOf(b).some((doc) => reasons.has(doc)) ||
            b.records.some((d) => reasons.has(d.doc))),
      );
      if (!split) break;
      this.queue.splice(this.queue.indexOf(split), 1);
      takeRecords(split, (d) => reasons.has(d.doc));
      takeRecords(split, () => true, "atomic");
      for (const doc of documentsOf(split)) if (!reasons.has(doc)) reasons.set(doc, "atomic");
      for (const [doc, updates] of split.docs)
        lost.set(doc, [...(lost.get(doc) ?? []), ...updates]);
    }
    for (const batch of [...this.inflight.values(), ...this.queue]) {
      takeRecords(batch, (d) => reasons.has(d.doc));
      for (const doc of reasons.keys()) {
        batch.models.delete(doc);
        const updates = batch.docs.get(doc);
        if (!updates) continue;
        batch.docs.delete(doc);
        lost.set(doc, [...(lost.get(doc) ?? []), ...updates]);
      }
    }
    this.queue = this.queue.filter((b) => !isEmpty(b));
    for (const [doc, updates] of lost) {
      const ydoc = this.open.get(doc);
      const state = ydoc ? Y.encodeStateAsUpdate(ydoc) : (this.bytes(doc) ?? merge(updates));
      refusals.push({
        kind: "document",
        doc,
        reason: reasons.get(doc)!,
        lost: merge(updates),
        state,
      });
    }
    for (const doc of reasons.keys()) this.forget(doc);
    return refusals;
  }

  private want(docs: Iterable<string>) {
    for (const doc of docs) {
      this.wanted.add(doc);
      if (this.state === "online") this.link?.send(encode({ type: "fetch", doc }));
    }
  }

  private refused(ref: number, list: Refused[]) {
    const batch = this.inflight.get(ref)!;
    const refusals: Refusal[] = [];
    const reasons = new Map<string, Reason>();
    for (const { doc, reason, record } of list) {
      if (record) {
        const found = batch.records.find((d) => d.doc === doc && d.id === record);
        if (!found) continue;
        batch.records.splice(batch.records.indexOf(found), 1);
        const { doc: _, ...draft } = found;
        refusals.push({ kind: "record", doc, reason, draft });
      } else if (batch.docs.has(doc) || batch.models.has(doc)) {
        // Otherwise an earlier answer already took it out and asked for the document.
        reasons.set(doc, reason);
      }
    }
    if (reasons.size) refusals.push(...this.lose(reasons));
    this.inflight.delete(ref);
    this.want(reasons.keys());
    if (refusals.length) this.onRefused?.(refusals);
  }

  private drop(docs: string[]) {
    if (!docs.length) return;
    const gone = new Set(docs);
    const reasons = new Map<string, Reason>(docs.map((doc) => [doc, "forbidden"]));
    const refusals = this.lose(reasons);
    for (const doc of docs) {
      this.wanted.delete(doc);
      this.newer.delete(doc);
    }
    this.want([...reasons.keys()].filter((doc) => !gone.has(doc)));
    if (refusals.length) this.onRefused?.(refusals);
    this.onGone?.(docs);
  }

  // Puts the relay's copy of a document in place of this device's, keeping changes that are
  // still on their way.
  private replace(doc: string, items: Item[], records: RecordItem[]) {
    this.wanted.delete(doc);
    this.forget(doc);
    if (kindOf(doc)?.log) {
      for (const record of records) this.store(record);
    } else {
      const read = items.map((item) => this.read(item));
      const updates = [...read.map((r) => r.update), ...this.waiting(doc)];
      const note = updates.length === 1 ? (read[0]?.note ?? null) : null;
      if (updates.length) this.closed.set(doc, { updates, note });
    }
    this.onReload?.([doc]);
  }

  private receive(m: RelayMessage) {
    switch (m.type) {
      case "sync":
        this.drop(m.gone);
        this.apply(m.items, m.records);
        this.seen = Math.max(this.seen, m.head);
        this.state = "online";
        this.want(this.wanted);
        this.flush();
        break;
      case "updates":
        if (m.from !== this.seen) return this.resync();
        this.drop(m.gone);
        this.apply(m.items, m.records);
        this.seen = m.head;
        break;
      case "whole":
        if (m.from !== this.seen) return this.resync();
        this.replace(m.doc, m.items, m.records);
        this.seen = m.head;
        break;
      case "ack":
        if (m.from !== this.seen) return this.resync();
        this.seen = m.head;
        if (m.refused.length) this.refused(m.ref, m.refused);
        else this.inflight.delete(m.ref);
        break;
      case "compact":
        for (const doc of m.docs) this.due.add(doc);
        break;
      case "models":
        for (const { doc, model } of m.docs) this.newer.set(doc, model);
        this.onTooOld?.(m.docs.map((d) => d.doc));
        break;
      case "refused":
        if (m.doc) this.onSnapshotRefused?.(m.doc, m.reason);
        else this.onStopped?.(m.reason);
        break;
      case "presence":
        this.onPresence?.(m.doc, m.author, this.seal ? this.seal.open(m.doc, m.state) : m.state);
        break;
    }
    if (this.idle && this.due.size) {
      const docs = [...this.due];
      this.due.clear();
      this.compact(docs);
    }
    if (this.idle) for (const w of this.waiters.splice(0)) w();
  }

  // Sends the relay a snapshot of each doc as this device holds it, to replace the updates the
  // device has seen. The relay asks for these; a device may also offer them. A closed doc is
  // opened for it and closed again.
  compact(docs: Iterable<string>): void {
    if (!this.idle) return;
    for (const doc of docs) {
      if (!this.has(doc) || this.newer.has(doc)) continue;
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
    return (
      this.state === "online" && !this.queue.length && !this.inflight.size && !this.wanted.size
    );
  }

  // Resolves once online with nothing waiting to be sent or acknowledged.
  whenIdle(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}
