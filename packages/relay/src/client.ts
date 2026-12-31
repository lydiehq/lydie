import * as Y from "yjs";

import { atLeast, kindOf } from "./kinds.ts";
import type { Level } from "./kinds.ts";
import { mayChange, redact } from "./log.ts";
import type { LogDraft, LogRecord } from "./log.ts";
import { build, joinParts, mergeUpdates, noteOf, readParts } from "./parts.ts";
import {
  CLOSE,
  decodeRelay,
  encode,
  MAX_MESSAGE_BYTES,
  MAX_PUSH_PARTS,
  MAX_PUSH_RECORDS,
  MODEL,
} from "./protocol.ts";
import type {
  DraftItem,
  Item,
  Model,
  PageLevel,
  Partly,
  Push,
  Reason,
  RecordItem,
  Refused,
  RelayMessage,
} from "./protocol.ts";
import {
  MAX_COMMENT_BYTES,
  MAX_UPDATE_BYTES,
  squeeze,
  squeezeSnapshot,
  unsqueeze,
  wrap,
} from "./seal.ts";
import type { Seal } from "./seal.ts";
import { RESEND, RETRY_MS, rowId, Saver } from "./storage.ts";
import type { Edit, StoredItem, SyncStorage } from "./storage.ts";
import type { Link, Transport } from "./transport.ts";

export const REMOTE = Symbol("remote");

// Kept beside the documents (`keep`).
const UNREADABLE = "relay:unreadable:";

// Browsers have no setImmediate.
const later: (run: () => void) => void =
  typeof setImmediate === "function" ? (run) => setImmediate(run) : (run) => setTimeout(run, 0);

// `signed-out`: the relay does not take this device's token, or its session ended. `no-access`: the
// person is not in this workspace. In both, everything stays on the device and may be edited.
export type ClientState = "offline" | "connecting" | "online" | "signed-out" | "no-access";

export type ClientOptions = {
  // Updates are sealed before they leave and opened when they arrive. Without one they travel
  // as they are.
  seal?: Seal;
  // What this device puts beside a snapshot it makes of a doc (for a page: its file's text).
  note?: (doc: string, ydoc: Y.Doc) => Uint8Array | null;
  // The highest document model this app can write (the newest there is when left out).
  model?: number;
  // The largest message the relay takes.
  maxMessageBytes?: number;
};

// What the relay did not take and this device no longer has.
// - document: `lost` is the updates that had not been stored, `state` the document as it was here
//   with them in it, enough to keep as a conflict copy. `follows`: typed into the old document after
//   the last refusal of it, which this one takes the place of: its `state` has both;
// - record: a log record.
export type Refusal =
  | {
      kind: "document";
      doc: string;
      reason: Reason;
      lost: Uint8Array;
      state: Uint8Array;
      follows: boolean;
    }
  | { kind: "record"; doc: string; reason: Reason; draft: LogDraft };

// Each has a hook of the same name on the client, for one listener; `subscribe` hears them all.
export type ClientEvent =
  | { type: "state"; state: ClientState }
  // A message's updates were applied.
  | { type: "remote"; docs: Set<string> }
  // Someone on this device changed a document. A folder and an editor over one client hear each other so.
  | { type: "local"; docs: ReadonlySet<string> }
  // What waits to be taken by the relay changed.
  | { type: "unsent"; docs: ReadonlySet<string> }
  // Documents this device may no longer read; its copies were dropped first.
  | { type: "gone"; docs: string[] }
  // Changes the relay refused, or that were waiting when access was lost. The device's copy of a
  // refused document is dropped and asked for again, since an edit cannot be taken out of a Yjs
  // document.
  | { type: "refused"; refusals: Refusal[] }
  // Documents whose copy was replaced by the relay's: a Y.Doc from `doc(id)` is dead, ask again.
  | { type: "reload"; docs: string[] }
  // What this device may do with these pages changed.
  | { type: "level"; pages: ReadonlySet<string> }
  // Documents in a newer model than this app writes: readable, but every change is refused.
  | { type: "too-old"; docs: string[] }
  // Documents with an update in them that this device cannot read (`isUnreadable`).
  | { type: "unreadable"; docs: string[] }
  | { type: "snapshot-refused"; doc: string; reason: Reason }
  // The relay is about to hang up, and why. What was not acknowledged is kept.
  | { type: "stopped"; reason: Reason }
  // `peer`: the connection it came from. `left`: that one's presence in the document is over.
  | { type: "presence"; doc: string; author: string; peer: number; state: Uint8Array }
  | { type: "left"; doc: string; peer: number };

type QueuedRecord = Extract<StoredItem, { kind: "record" }>;
type QueuedModel = Extract<StoredItem, { kind: "model" }>;

// Local changes waiting to be sent or acknowledged. With a `group` they are stored all or none.
// `isClosed`: takes no more changes; `isStored`: all it has is in the storage.
type Batch = {
  group: string | null;
  isClosed: boolean;
  isStored: boolean;
  edits: Map<string, Edit[]>;
  records: QueuedRecord[];
  models: QueuedModel[];
};

const newBatch = (group: string | null): Batch => ({
  group,
  isClosed: false,
  isStored: false,
  edits: new Map(),
  records: [],
  models: [],
});

const isEmpty = (b: Batch) => !b.edits.size && !b.records.length && !b.models.length;

const documentsOf = (b: Batch) => [...b.edits.keys(), ...b.models.map((m) => m.doc)];

function addTo(edits: Map<string, Edit[]>, doc: string, more: Edit[]) {
  const list = edits.get(doc);
  if (list) list.push(...more);
  else edits.set(doc, [...more]);
}

// More than the numbers and lengths around one part of a push take.
const PART_OVERHEAD = 32;
const nameBytes = (...names: string[]) => names.reduce((sum, name) => sum + 3 * name.length, 0);

const bytesOf = (edits: Edit[]) => mergeUpdates(edits.map((e) => e.update));

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

// The header is sealed with the payload's text beside it, so a relay cannot pass one comment's
// words off as another's.
const recordContext = (doc: string, d: LogDraft) => [doc, d.op, d.id, d.target].join("\n");

// Someone's own records that a relay has lost, to be sent again: not of a comment that was deleted, nor
// what is about one that the relay does not know and they cannot give back.
function ownAfter(log: LogRecord[], from: number, me: string): LogDraft[] {
  const known = log.filter((r) => r.seq <= from);
  const created = new Map(log.filter((r) => r.op === "create").map((r) => [r.id, r]));
  const deleted = new Set<string>();
  for (const r of log) {
    const comment = r.op === "delete" && created.get(r.target);
    if (comment && mayChange("delete", r, comment)) deleted.add(comment.id);
  }
  const comments = new Set(known.flatMap((r) => (r.op === "create" ? [r.id] : [])));
  const threads = new Set(known.flatMap((r) => (r.op === "create" ? [r.target] : [])));
  return log
    .filter((r) => {
      if (r.seq <= from || r.author !== me) return false;
      if (r.op === "resolve" || r.op === "reopen") return threads.has(r.target);
      if (r.op !== "create") {
        return comments.has(r.target) && (r.op === "delete" || !deleted.has(r.target));
      }
      if (deleted.has(r.id)) return false;
      comments.add(r.id);
      threads.add(r.target);
      return true;
    })
    .map(({ op, id, target, payload }) => ({ op, id, target, payload }));
}

// The document of a refused change, until the relay's copy is here. Whoever holds it does not know yet,
// so what they type into it (`typed`, not handed over yet) is handed back as well.
type Retired = { ydoc: Y.Doc; reason: Reason; typed: Uint8Array[]; isTold: boolean };

// A doc this device holds but has not opened: its parts as they arrived. They are looked into only
// when something reads the doc, so what is wrong with one is found then.
type Closed = { parts: Uint8Array[] };
// More are put together, or a page nobody opens would grow with every key someone else types.
const MAX_PARTS = 64;

// A device's copy of the docs it may read, kept in step with the relay. A doc stays closed, as
// the bytes it arrived in, until something on the device opens it: ten thousand open Yjs
// documents are 300 MB, and most pages are never looked at in a session. Local changes queue
// while offline and are sent (merged per doc) once the relay has answered `hello`; a push not yet
// acknowledged when the connection drops is sent again, which Yjs makes harmless.
export class SyncClient {
  seen = 0;
  // While what the device lacks is still coming in parts: of which documents it has more than `seen`.
  private partly: Partly | null = null;
  // And the level of pages in a part that the first one did not name.
  private common: Level = "none";
  // And the number it will have when all of it is here.
  private coming = 0;
  // The relay's history that `seen` is a number of.
  history = "";
  // Sends a change only once it is stored. For a device that keeps its changes elsewhere too, as a
  // folder does: started again without one the relay has, it would make the change a second time.
  storesFirst = false;
  onRemote: ((docs: Set<string>) => void) | null = null;
  onGone: ((docs: string[]) => void) | null = null;
  onRefused: ((refusals: Refusal[]) => void) | null = null;
  onReload: ((docs: string[]) => void) | null = null;
  onTooOld: ((docs: string[]) => void) | null = null;
  onSnapshotRefused: ((doc: string, reason: Reason) => void) | null = null;
  onStopped: ((reason: Reason) => void) | null = null;
  onPresence: ((doc: string, author: string, state: Uint8Array) => void) | null = null;

  private current: ClientState = "offline";
  private open = new Map<string, Y.Doc>();
  private closed = new Map<string, Closed>();
  private retired = new Map<string, Retired>();
  private logs = new Map<string, LogRecord[]>();
  // By page, for every page the relay has told this device of.
  private levels = new Map<string, Level>();
  private kept = new Map<string, string>();
  private queue: Batch[] = [];
  private grouping: Batch | null = null;
  private inflight = new Map<number, { batch: Batch; bytes: number }>();
  // Documents asked for whole, whose answer has not come.
  private wanted = new Set<string>();
  // Documents the relay asked a snapshot of, made once nothing is waiting to be sent.
  private due = new Set<string>();
  private newer = new Map<string, number>();
  // Documents with a part that cannot be read. "stored": found by an earlier run, whose app may have
  // known less than this one, so the relay is asked for the document once.
  private unreadable = new Map<string, "stored" | "found">();
  // What a relay that lost its log is given again. "due": it has to be, once connected; the storage
  // knows. Otherwise what of it has not been answered.
  private resending: "no" | "due" | Set<Edit> = "no";
  // Who is at the other connections, by number. The relay says it once.
  private authors = new Map<number, string>();
  private listeners = new Set<(event: ClientEvent) => void>();
  private saver: Saver | null = null;
  private link: Link | null = null;
  private transport: Transport | null = null;
  private nextRef = 1;
  private flushing = false;
  private storing = false;
  private waiters: (() => void)[] = [];
  private readonly seal: Seal | null;
  private readonly noteOf: ClientOptions["note"];
  private readonly model: number;
  private readonly maxMessageBytes: number;

  constructor(options: ClientOptions = {}) {
    this.seal = options.seal ?? null;
    this.noteOf = options.note;
    this.model = options.model ?? MODEL;
    this.maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  }

  // A client that starts from what `storage` holds and keeps it up to date.
  static async open(storage: SyncStorage, options: ClientOptions = {}): Promise<SyncClient> {
    const client = new SyncClient(options);
    const stored = await storage.load();
    client.seen = stored.seen;
    client.partly = stored.partly;
    const waiting: { id: string; group: string | null; add(batch: Batch): void }[] = [];
    for (const { id, doc, update: part, unsent, group = null } of stored.updates) {
      const closed = client.closed.get(doc);
      if (closed) closed.parts.push(part);
      else client.closed.set(doc, { parts: [part] });
      if (!unsent) continue;
      const { update } = unsqueeze(part);
      const edit: Edit = { id, update, group, state: "waiting", row: null };
      edit.row = { id, edits: [edit] };
      waiting.push({ id, group, add: (batch) => addTo(batch.edits, doc, [edit]) });
    }
    for (const item of stored.items) {
      const add = (batch: Batch) => {
        if (item.kind === "record") batch.records.push(item);
        else batch.models.push(item);
      };
      waiting.push({ id: item.id, group: item.group, add });
    }
    const groups = new Map<string, Batch>();
    for (const { group, add } of waiting.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      let batch = group === null ? client.batch() : groups.get(group);
      if (!batch) {
        batch = newBatch(group);
        groups.set(group!, batch);
        client.queue.push(batch);
      }
      add(batch);
    }
    for (const { doc, record } of stored.records.sort((a, b) => a.record.seq - b.record.seq)) {
      const log = client.logs.get(doc);
      if (log) log.push(record);
      else client.logs.set(doc, [record]);
    }
    for (const { page, level } of stored.levels) {
      if (level !== "none") client.levels.set(page, level);
    }
    for (const { key, value } of stored.kept) if (value !== null) client.kept.set(key, value);
    client.history = stored.history;
    if (client.takeKept(RESEND).size) client.resending = "due";
    for (const key of client.takeKept(UNREADABLE).keys()) {
      client.unreadable.set(key.slice(UNREADABLE.length), "stored");
    }
    const at = () => {
      const { history, seen, partly } = client;
      return { history, seen, partly };
    };
    client.saver = new Saver(storage, at, () => {
      const docs = client.batches().flatMap(documentsOf);
      client.tell({ type: "unsent", docs: new Set(docs) });
    });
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
    switch (event.type) {
      case "remote":
        this.onRemote?.(event.docs);
        break;
      case "gone":
        this.onGone?.(event.docs);
        break;
      case "refused":
        this.onRefused?.(event.refusals);
        break;
      case "reload":
        this.onReload?.(event.docs);
        break;
      case "too-old":
        this.onTooOld?.(event.docs);
        break;
      case "snapshot-refused":
        this.onSnapshotRefused?.(event.doc, event.reason);
        break;
      case "stopped":
        this.onStopped?.(event.reason);
        break;
      case "presence":
        this.onPresence?.(event.doc, event.author, event.state);
        break;
    }
    for (const listener of [...this.listeners]) listener(event);
  }

  // What this device may do with a document's page; null while the relay has not said, as for a page
  // just made here.
  level(id: string): Level | null {
    return this.levels.get(kindOf(id)?.page ?? id) ?? null;
  }

  // Whether the relay would take a change to this document, as far as this device was told.
  mayWrite(id: string): boolean {
    const kind = kindOf(id);
    if (!kind || this.newer.has(id) || this.unreadable.has(id)) return false;
    const level = this.levels.get(kind.page);
    return level === undefined || atLeast(level, kind.write);
  }

  // Whether this device dropped its copy of a document and waits for the relay's. Until that is here
  // (`reload`, or `gone`) the document must not be made anew.
  awaits(id: string): boolean {
    return this.wanted.has(id);
  }

  // Whether a document has an update in it that this device cannot read. The rest of it is there, and
  // still kept in step, but it is not to be written: nobody here knows what it says. It ends with a
  // copy that can be read (`reload`).
  isUnreadable(id: string): boolean {
    return this.unreadable.has(id);
  }

  private markUnreadable(id: string) {
    const before = this.unreadable.get(id);
    this.unreadable.set(id, "found");
    if (before) return;
    this.keep(UNREADABLE + id, "1");
    this.tell({ type: "unreadable", docs: [id] });
  }

  private readable(id: string) {
    if (this.unreadable.delete(id)) this.keep(UNREADABLE + id, null);
  }

  // How many changes made here to a document the relay has not taken.
  unsent(id: string): number {
    let count = 0;
    for (const batch of this.batches()) {
      count += batch.edits.get(id)?.length ?? 0;
      for (const { doc } of batch.records) if (doc === id) count++;
      for (const { doc } of batch.models) if (doc === id) count++;
    }
    return count;
  }

  // Whether a change made here is only in memory: the storage takes nothing, and the relay has not got it.
  isUnsafe(id: string): boolean {
    return (this.saver?.isFailing ?? false) && this.unsent(id) > 0;
  }

  // Resolves when everything so far is stored; at once without a storage.
  save(): Promise<void> {
    return this.saver?.flush() ?? Promise.resolve();
  }

  // Stores something beside the documents, in one write with what changes in them until the end of
  // this task. null forgets it.
  keep(key: string, value: string | null): void {
    this.saver?.keep({ key, value });
  }

  // What an earlier run kept under keys that start with `prefix`. It is handed over once.
  takeKept(prefix: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, value] of this.kept) if (key.startsWith(prefix)) out.set(key, value);
    for (const key of out.keys()) this.kept.delete(key);
    return out;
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
    const closed = this.closed.get(id);
    const built = build(closed?.parts ?? [], REMOTE);
    ydoc = built.ydoc;
    this.closed.delete(id);
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      if (this.open.get(id) !== ydoc) return this.typedLate(id, update);
      const batch = this.batch();
      const { group } = batch;
      const edit: Edit = { id: rowId(), update, group, state: "waiting", row: null };
      addTo(batch.edits, id, [edit]);
      this.saver?.edited(id, edit);
      this.scheduleFlush();
      this.tell({ type: "local", docs: new Set([id]) });
      this.tell({ type: "unsent", docs: new Set([id]) });
    });
    this.open.set(id, ydoc);
    if (!built.isWhole) this.markUnreadable(id);
    return ydoc;
  }

  // Changes a doc without leaving it open: one that was closed is closed again.
  change<T>(id: string, fn: (ydoc: Y.Doc) => T): T {
    const wasOpen = this.open.has(id);
    const ydoc = this.doc(id);
    try {
      return fn(ydoc);
    } finally {
      if (!wasOpen) this.shut(id, ydoc);
    }
  }

  private shut(id: string, ydoc: Y.Doc, part = wrap(Y.encodeStateAsUpdate(ydoc))) {
    this.open.delete(id);
    // One that was only looked at, and that nobody has, is no page.
    const isEmpty = !ydoc.store.clients.size && this.level(id) === null;
    if (!isEmpty) this.closed.set(id, { parts: [part] });
    ydoc.destroy();
  }

  // A closed doc's note, when it still describes the doc; otherwise null (read a copy instead).
  note(id: string): Uint8Array | null {
    return noteOf(this.closed.get(id)?.parts ?? []);
  }

  // A closed doc as a document of the caller's own, to read and destroy.
  copy(id: string): Y.Doc | null {
    const closed = this.closed.get(id);
    if (!closed) return null;
    const { ydoc, isWhole } = build(closed.parts);
    if (!isWhole) this.markUnreadable(id);
    return ydoc;
  }

  // Closes an open doc with nothing left to send, keeping its bytes.
  close(id: string): void {
    const ydoc = this.open.get(id);
    if (ydoc && !this.waiting(id).length) this.shut(id, ydoc);
  }

  // A log's records as the relay stored them, in order.
  records(id: string): readonly LogRecord[] {
    return this.logs.get(id) ?? [];
  }

  // Records of a log that the relay has not stored yet.
  drafts(id: string): LogDraft[] {
    const stored = new Set(this.records(id).map((r) => r.id));
    return this.batches()
      .flatMap((b) => b.records)
      .filter((q) => q.doc === id && !stored.has(q.draft.id))
      .map((q) => q.draft);
  }

  // Adds a record to a log and returns its id (for "create", the comment's).
  append(id: string, record: Omit<LogDraft, "id" | "payload"> & Partial<LogDraft>): string {
    if (!kindOf(id)?.log) throw new Error(`${id} is not a log`);
    const { op, target, payload = new Uint8Array() } = record;
    const draft = { op, id: record.id ?? newId(), target, payload };
    const batch = this.batch();
    const item: QueuedRecord = { id: rowId(), doc: id, group: batch.group, kind: "record", draft };
    batch.records.push(item);
    this.saver?.queued(item);
    this.scheduleFlush();
    this.tell({ type: "unsent", docs: new Set([id]) });
    return draft.id;
  }

  // Changes made in `run`, across any number of documents, are stored all or not at all.
  atomic<T>(run: () => T): T {
    if (this.grouping) return run();
    const batch = newBatch(rowId());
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
    const { models, group } = this.batch();
    if (models.some((m) => m.doc === id && m.model >= model)) return;
    const item: QueuedModel = { id: rowId(), doc: id, group, kind: "model", model };
    models.push(item);
    this.saver?.queued(item);
    this.scheduleFlush();
    this.tell({ type: "unsent", docs: new Set([id]) });
  }

  // The model a document needs when this app is too old to write it, or null.
  tooOldFor(id: string): number | null {
    return this.newer.get(id) ?? null;
  }

  private batch(): Batch {
    if (this.grouping) return this.grouping;
    const last = this.queue.at(-1);
    if (last?.group === null && !last.isClosed) return last;
    const batch = newBatch(null);
    this.queue.push(batch);
    return batch;
  }

  // Everything the relay has not answered, oldest first.
  private batches(): Batch[] {
    return [...[...this.inflight.values()].map((sent) => sent.batch), ...this.queue];
  }

  private waiting(id: string): Edit[] {
    return this.batches().flatMap((b) => b.edits.get(id) ?? []);
  }

  connect(transport: Transport): void {
    if (this.link) return;
    this.transport = transport;
    this.enter("connecting");
    const link = transport({
      message: (bytes) => {
        if (this.link === link) this.receive(decodeRelay(bytes));
      },
      close: (code) => {
        if (this.link === link) this.dropped(code);
      },
    });
    this.link = link;
    const { history, seen: since, model, partly } = this;
    link.send(encode({ type: "hello", history, since, model, partly }));
  }

  disconnect(): void {
    const link = this.link;
    if (!link) return;
    this.dropped();
    link.close();
  }

  private dropped(code?: number) {
    this.link = null;
    this.authors.clear();
    const waiting = this.batches();
    this.inflight.clear();
    this.due.clear();
    this.queue = [];
    for (const batch of waiting) {
      if (batch.group !== null) {
        this.queue.push(batch);
        continue;
      }
      let last = this.queue.at(-1);
      if (last?.group !== null) this.queue.push((last = newBatch(null)));
      for (const [doc, edits] of batch.edits) addTo(last.edits, doc, edits);
      last.records.push(...batch.records);
      last.models.push(...batch.models);
    }
    if (code === CLOSE.signedOut) this.enter("signed-out");
    else if (code === CLOSE.noAccess) this.enter("no-access");
    else this.enter("offline");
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
    while (this.link && this.state === "online" && this.queue.length) {
      // A relay hangs up on a device that sends faster than it handles. The next answer goes on.
      let bytes = 0;
      for (const sent of this.inflight.values()) bytes += sent.bytes;
      if (bytes >= this.maxMessageBytes) return;
      const batch = this.queue[0]!;
      if (this.storesFirst && this.saver && !batch.isStored) return this.storeQueue(this.saver);
      const push = this.cut(batch);
      this.queue = this.queue.filter((b) => b !== batch || !isEmpty(b));
      if (!push) continue;
      const ref = this.nextRef++;
      const message = encode({ type: "push", ref, ...push.parts });
      this.inflight.set(ref, { batch: push.batch, bytes: message.byteLength });
      this.link.send(message);
    }
  }

  private storeQueue(saver: Saver) {
    if (this.storing) return;
    this.storing = true;
    const batches = this.queue.filter((batch) => !batch.isStored);
    for (const batch of batches) batch.isClosed = true;
    const after = (then: () => void) => () => {
      this.storing = false;
      then();
    };
    void saver.flush().then(
      after(() => {
        for (const batch of batches) batch.isStored = true;
        this.flush();
      }),
      after(() => void setTimeout(() => this.flush(), RETRY_MS)),
    );
  }

  // Moves as much of a batch as one message takes into a batch of its own, sealed and ready. What
  // cannot be sent at all, because it does not fit alone, is handed back as refused: null then.
  private cut(batch: Batch) {
    const all = newBatch(batch.group);
    const parts = {
      atomic: batch.group !== null,
      items: [] as Push[],
      records: [] as DraftItem[],
      models: [] as Model[],
    };
    let bytes = PART_OVERHEAD;
    const fits = (more: number) => bytes + more <= this.maxMessageBytes;
    const tooLarge = (docs: Iterable<string>) => {
      this.giveBack(new Map([...docs].map((doc) => [doc, "invalid"])));
      return null;
    };
    const everything = () => [...documentsOf(batch), ...batch.records.map((q) => q.doc)];

    for (const item of batch.models) bytes += PART_OVERHEAD + nameBytes(item.doc);
    parts.models = batch.models.map(({ doc, model }) => ({ doc, model }));
    all.models = batch.models;
    const edits = new Map(batch.edits);
    let said = 0;
    // Leaves in the batch what is not in this message.
    const done = () => {
      batch.models = [];
      batch.edits = edits;
      batch.records = batch.records.slice(said);
      return { batch: all, parts };
    };
    for (const [doc, waiting] of batch.edits) {
      let count = waiting.length;
      for (;;) {
        const [first] = waiting;
        const plain = bytesOf(waiting.slice(0, count));
        const update = this.out(doc, (count === 1 && first?.packed) || squeeze(plain));
        const more = update.byteLength + PART_OVERHEAD + nameBytes(doc);
        const isReadable = plain.byteLength <= MAX_UPDATE_BYTES;
        if (isReadable && fits(more) && parts.items.length < MAX_PUSH_PARTS) {
          bytes += more;
          parts.items.push({ doc, update });
          break;
        }
        if (parts.atomic) return tooLarge(everything());
        if (parts.items.length || parts.models.length) return done();
        if (count === 1) return tooLarge([doc]);
        count = Math.ceil(count / 2);
      }
      all.edits.set(doc, waiting.slice(0, count));
      if (count < waiting.length) {
        edits.set(doc, waiting.slice(count));
        return done();
      }
      edits.delete(doc);
    }
    for (const [i, { doc, draft }] of batch.records.entries()) {
      const isLong = draft.payload.byteLength > MAX_COMMENT_BYTES;
      const payload = draft.payload.byteLength
        ? this.out(recordContext(doc, draft), squeeze(draft.payload))
        : draft.payload;
      const more = payload.byteLength + PART_OVERHEAD + nameBytes(doc, draft.id, draft.target);
      if (isLong || !fits(more) || i === MAX_PUSH_RECORDS) {
        if (parts.atomic) return tooLarge(everything());
        if (parts.items.length || parts.models.length || i) return done();
        const [item] = batch.records.splice(0, 1);
        this.saver?.unqueued(item!);
        this.giveBack(new Map(), [{ kind: "record", doc, reason: "invalid", draft }]);
        return null;
      }
      bytes += more;
      parts.records.push({ ...draft, doc, payload });
      all.records.push(batch.records[i]!);
      said = i + 1;
    }
    return done();
  }

  // An update as it is kept, or null when it is sealed with another key or not at all.
  private opened(item: Item): Uint8Array | null {
    if (!this.seal) return item.update.slice();
    try {
      return this.seal.open(item.doc, item.update);
    } catch {
      this.markUnreadable(item.doc);
      return null;
    }
  }

  private apply(items: Item[], records: RecordItem[], levels: PageLevel[]) {
    const byDoc = new Map<string, Uint8Array[]>();
    for (const item of items) {
      const part = this.opened(item);
      if (!part) continue;
      const got = byDoc.get(item.doc);
      if (got) got.push(part);
      else byDoc.set(item.doc, [part]);
    }
    for (const [doc, parts] of byDoc) {
      this.saver?.received(doc, parts);
      // The whole document is on its way and has this in it. Only the stored copy still counts on it.
      if (this.wanted.has(doc)) byDoc.delete(doc);
      else this.take(doc, parts);
    }
    const changed = new Set(byDoc.keys());
    for (const record of records) {
      this.store(record);
      changed.add(record.doc);
    }
    this.setLevels(levels);
    if (changed.size) this.tell({ type: "remote", docs: changed });
  }

  private take(doc: string, parts: Uint8Array[]) {
    const ydoc = this.open.get(doc);
    if (!ydoc) {
      const closed = this.closed.get(doc);
      if (!closed) return void this.closed.set(doc, { parts });
      for (const part of parts) closed.parts.push(part);
      if (closed.parts.length <= MAX_PARTS) return;
      const joined = joinParts(closed.parts);
      if (joined) closed.parts = [joined];
      return;
    }
    const { update, isWhole } = readParts(parts);
    if (!isWhole) this.markUnreadable(doc);
    if (!update) return;
    try {
      Y.applyUpdate(ydoc, update, REMOTE);
    } catch (error) {
      // Yjs passes on what a listener throws, and then the update is in the document all the same.
      const { ydoc: copy, isWhole: isSound } = build([wrap(Y.encodeStateAsUpdate(ydoc)), ...parts]);
      copy.destroy();
      if (isSound) console.error("relay: a listener failed on a remote change", error);
      else this.markUnreadable(doc);
    }
  }

  private setLevels(levels: Iterable<PageLevel>) {
    const pages = new Set<string>();
    for (const { page, level } of levels) {
      if (this.levels.get(page) === level) continue;
      this.levels.set(page, level);
      this.saver?.leveled({ page, level });
      pages.add(page);
    }
    if (pages.size) this.tell({ type: "level", pages });
  }

  // `sync` names only the pages whose level is not the one most of them have.
  private allLevels({ level, levels }: Extract<RelayMessage, { type: "sync" }>) {
    const all = new Map<string, Level>();
    if (level === "none") {
      const named = new Set(levels.map(({ page }) => page));
      for (const page of this.levels.keys()) {
        if (named.has(page)) continue;
        this.levels.delete(page);
        this.saver?.leveled({ page, level });
      }
    } else for (const page of this.levels.keys()) all.set(page, level);
    for (const exception of levels) all.set(exception.page, exception.level);
    return [...all].map(([page, its]) => ({ page, level: its }));
  }

  private arrive(m: Extract<RelayMessage, { type: "sync" | "more" }>, head: number) {
    const pages = new Set([...m.items, ...m.records].map(({ doc }) => kindOf(doc)?.page ?? doc));
    const levels: PageLevel[] = [];
    for (const page of pages) {
      if (!this.levels.has(page)) levels.push({ page, level: this.common });
    }
    this.apply(m.items, m.records, levels);
    if (m.isLast) {
      this.reached(head);
      return this.greeted();
    }
    if (!m.upTo) return;
    this.partly = { upTo: m.upTo, head };
    this.saver?.moved();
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
        const opened = this.seal ? this.seal.open(context, sealed) : sealed;
        record.payload = unsqueeze(opened, MAX_COMMENT_BYTES).update;
      } catch {
        record.payload = new Uint8Array();
      }
    }
    this.saver?.recorded(doc, record);
    if (record.op === "delete") {
      const comment = log.find((r) => r.op === "create" && r.id === record.target);
      if (!comment || !mayChange("delete", record, comment)) return;
      for (const changed of redact(log, comment.id)) this.saver?.recorded(doc, changed);
    }
  }

  private typedLate(doc: string, update: Uint8Array) {
    const retired = this.retired.get(doc);
    if (retired?.typed.push(update) === 1) later(() => this.handOver(doc, retired));
  }

  private handOver(doc: string, retired: Retired) {
    const { ydoc, reason, typed, isTold: follows } = retired;
    if (!typed.length) return;
    const lost = mergeUpdates(typed.splice(0));
    retired.isTold = true;
    const state = Y.encodeStateAsUpdate(ydoc);
    this.tell({
      type: "refused",
      refusals: [{ kind: "document", doc, reason, lost, state, follows }],
    });
  }

  private forget(doc: string) {
    const retired = this.retired.get(doc);
    if (retired) this.handOver(doc, retired);
    retired?.ydoc.destroy();
    this.retired.delete(doc);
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
    const lost = new Map<string, Edit[]>();
    const takeRecords = (batch: Batch, taken: (q: QueuedRecord) => boolean, reason?: Reason) => {
      for (const item of batch.records.filter(taken)) {
        const { doc, draft } = item;
        refusals.push({ kind: "record", doc, reason: reason ?? reasons.get(doc)!, draft });
        this.saver?.unqueued(item);
      }
      batch.records = batch.records.filter((q) => !taken(q));
    };
    const takeModels = (batch: Batch) => {
      for (const item of batch.models) if (reasons.has(item.doc)) this.saver?.unqueued(item);
      batch.models = batch.models.filter((item) => !reasons.has(item.doc));
    };
    for (;;) {
      const split = this.queue.find(
        (b) =>
          b.group !== null &&
          (documentsOf(b).some((doc) => reasons.has(doc)) ||
            b.records.some((d) => reasons.has(d.doc))),
      );
      if (!split) break;
      this.queue.splice(this.queue.indexOf(split), 1);
      takeRecords(split, (d) => reasons.has(d.doc));
      takeRecords(split, () => true, "atomic");
      for (const doc of documentsOf(split)) if (!reasons.has(doc)) reasons.set(doc, "atomic");
      takeModels(split);
      for (const [doc, edits] of split.edits) addTo(lost, doc, edits);
    }
    for (const batch of this.batches()) {
      takeRecords(batch, (d) => reasons.has(d.doc));
      takeModels(batch);
      for (const doc of reasons.keys()) {
        const edits = batch.edits.get(doc);
        if (!edits) continue;
        batch.edits.delete(doc);
        addTo(lost, doc, edits);
      }
    }
    this.queue = this.queue.filter((b) => !isEmpty(b));
    for (const [doc, edits] of lost) {
      const ydoc = this.open.get(doc);
      const update = bytesOf(edits);
      const state = ydoc
        ? Y.encodeStateAsUpdate(ydoc)
        : (readParts(this.closed.get(doc)?.parts ?? []).update ?? update);
      refusals.push({
        kind: "document",
        doc,
        reason: reasons.get(doc)!,
        lost: update,
        state,
        follows: false,
      });
      this.saver?.settled(doc, edits, "lost");
      this.sentAgain(edits);
    }
    for (const [doc, reason] of reasons) {
      const ydoc = this.open.get(doc);
      this.open.delete(doc);
      this.forget(doc);
      if (ydoc) this.retired.set(doc, { ydoc, reason, typed: [], isTold: lost.has(doc) });
    }
    return refusals;
  }

  private want(docs: Iterable<string>) {
    for (const doc of docs) {
      this.wanted.add(doc);
      if (this.state === "online") this.link?.send(encode({ type: "fetch", doc }));
    }
  }

  // The relay will not have what waits for these documents, or this device cannot send it.
  private giveBack(reasons: Map<string, Reason>, more: Refusal[] = []) {
    const refusals = reasons.size ? [...more, ...this.lose(reasons)] : more;
    this.want(reasons.keys());
    if (!refusals.length) return;
    this.tell({ type: "refused", refusals });
    this.tell({ type: "unsent", docs: new Set(refusals.map((r) => r.doc)) });
  }

  private answered(ref: number, list: Refused[]) {
    const batch = this.inflight.get(ref)?.batch;
    if (!batch) return;
    const refusals: Refusal[] = [];
    const reasons = new Map<string, Reason>();
    const sent = new Set(documentsOf(batch));
    for (const { doc, reason, record } of list) {
      if (record) {
        const found = batch.records.find((q) => q.doc === doc && q.draft.id === record);
        if (!found) continue;
        batch.records.splice(batch.records.indexOf(found), 1);
        this.saver?.unqueued(found);
        refusals.push({ kind: "record", doc, reason, draft: found.draft });
      } else if (sent.has(doc)) {
        // Otherwise an earlier answer already took it out and asked for the document.
        reasons.set(doc, reason);
      }
    }
    this.giveBack(reasons, refusals);
    this.inflight.delete(ref);
    this.sentAgain([...batch.edits.values()].flat());
    for (const [doc, edits] of batch.edits) this.saver?.settled(doc, edits, "taken");
    for (const item of [...batch.records, ...batch.models]) this.saver?.unqueued(item);
    const docs = new Set([...documentsOf(batch), ...batch.records.map((q) => q.doc)]);
    if (docs.size) this.tell({ type: "unsent", docs });
    this.flush();
  }

  private drop(docs: string[]) {
    if (!docs.length) return;
    const gone = new Set(docs);
    const reasons = new Map<string, Reason>(docs.map((doc) => [doc, "forbidden"]));
    const refusals = this.lose(reasons);
    for (const doc of docs) {
      const page = kindOf(doc)?.page ?? doc;
      this.forget(doc);
      this.wanted.delete(doc);
      this.newer.delete(doc);
      this.readable(doc);
      this.levels.delete(page);
      this.saver?.gone(doc);
      this.saver?.leveled({ page, level: "none" });
    }
    this.want([...reasons.keys()].filter((doc) => !gone.has(doc)));
    if (refusals.length) this.tell({ type: "refused", refusals });
    this.tell({ type: "gone", docs });
  }

  // Puts the relay's copy of a document in place of this device's, keeping changes that are
  // still on their way.
  private replace({ doc, level, items, records }: Extract<RelayMessage, { type: "whole" }>) {
    this.wanted.delete(doc);
    const { page, log } = kindOf(doc)!;
    this.setLevels([{ page, level }]);
    if (log) {
      this.forget(doc);
      this.saver?.gone(doc);
      for (const record of records) this.store(record);
    } else if (!this.replacePage(doc, items)) return;
    this.tell({ type: "reload", docs: [doc] });
  }

  private replacePage(doc: string, items: Item[]): boolean {
    const theirs = items.flatMap((item) => this.opened(item) ?? []);
    const { ydoc, isWhole } = build(theirs);
    ydoc.destroy();
    if (isWhole && theirs.length === items.length) this.readable(doc);
    else {
      this.markUnreadable(doc);
      // The copy that is here has more in it than what can be read of the relay's.
      if (this.has(doc)) return false;
    }
    this.forget(doc);
    const mine = this.waiting(doc);
    const parts = [...theirs, ...mine.map((e) => wrap(e.update))];
    if (parts.length) this.closed.set(doc, { parts });
    this.saver?.replaced(doc, theirs, mine);
    return true;
  }

  // The relay goes on in another history, and has nothing of what this device was told or sent after
  // `from`: whatever of that the device still has, it gives back. Of a comment it can only give its own.
  private restart(history: string, from: number, me: string) {
    // In another history nobody can say what came with the parts of a copy that was cut off.
    const isLoss = from < this.seen || (this.partly !== null && this.history !== history);
    this.history = history;
    this.seen = from;
    this.partly = null;
    const lost: { doc: string; drafts: LogDraft[] }[] = [];
    for (const [doc, log] of isLoss ? this.logs : []) {
      const drafts = this.mayWrite(doc) ? ownAfter(log, from, me) : [];
      this.logs.set(
        doc,
        log.filter((r) => r.seq <= from),
      );
      lost.push({ doc, drafts });
    }
    const records = [...this.logs].flatMap(([doc, log]) => log.map((record) => ({ doc, record })));
    this.saver?.restarted(records);
    if (!isLoss) return;
    this.keep(RESEND, "1");
    this.resending = "due";
    // They go before what was written on top of them.
    const batch = newBatch(null);
    for (const { doc, drafts } of lost) {
      for (const draft of drafts) {
        const item: QueuedRecord = { id: rowId(), doc, group: null, kind: "record", draft };
        batch.records.push(item);
        this.saver?.queued(item);
      }
    }
    if (batch.records.length) this.queue.unshift(batch);
  }

  // Every page this device may write, as it has it. The relay has most of it, but only a device could
  // tell what is missing, and in Yjs a second time changes nothing.
  private sendAgain() {
    const batch = newBatch(null);
    const again = new Set<Edit>();
    for (const doc of this.ids()) {
      if (!this.mayWrite(doc)) continue;
      const ydoc = this.open.get(doc);
      const part = ydoc
        ? wrap(Y.encodeStateAsUpdate(ydoc))
        : joinParts(this.closed.get(doc)?.parts ?? []);
      if (!part) continue;
      const edit: Edit = {
        id: rowId(),
        packed: ydoc ? undefined : part,
        get update() {
          return unsqueeze(part).update;
        },
        group: null,
        state: "waiting",
        row: null,
      };
      batch.edits.set(doc, [edit]);
      again.add(edit);
    }
    this.resending = again;
    if (again.size) this.queue.unshift(batch);
    this.sentAgain([]);
    this.tell({ type: "unsent", docs: new Set(batch.edits.keys()) });
  }

  // The relay took these, or will not have them.
  private sentAgain(edits: Iterable<Edit>) {
    if (typeof this.resending === "string") return;
    for (const edit of edits) this.resending.delete(edit);
    if (this.resending.size) return;
    this.resending = "no";
    this.keep(RESEND, null);
  }

  private reached(head: number) {
    if (head === this.seen && !this.partly) return;
    this.seen = head;
    this.partly = null;
    this.saver?.moved();
  }

  // The device has all it lacked.
  private greeted() {
    this.enter("online");
    for (const [doc, from] of this.unreadable) if (from === "stored") this.wanted.add(doc);
    this.want(this.wanted);
    if (this.resending === "due") this.sendAgain();
    this.flush();
  }

  private receive(m: RelayMessage) {
    switch (m.type) {
      case "sync":
        if (m.history !== this.history || m.from < this.seen) {
          this.restart(m.history, m.from, m.user);
        }
        this.drop(m.gone);
        this.common = m.level;
        this.setLevels(this.allLevels(m));
        this.coming = m.head;
        this.arrive(m, m.head);
        break;
      case "more":
        this.arrive(m, this.coming);
        break;
      case "updates":
        if (m.from !== this.seen) return this.resync();
        this.drop(m.gone);
        this.apply(m.items, m.records, m.levels);
        this.reached(m.head);
        break;
      case "whole":
        if (m.from !== this.seen) return this.resync();
        this.replace(m);
        this.reached(m.head);
        break;
      case "ack":
        if (m.from !== this.seen) return this.resync();
        this.reached(m.head);
        this.answered(m.ref, m.refused);
        break;
      case "compact":
        for (const doc of m.docs) this.due.add(doc);
        break;
      case "models":
        for (const { doc, model } of m.docs) this.newer.set(doc, model);
        this.tell({ type: "too-old", docs: m.docs.map((d) => d.doc) });
        break;
      case "refused":
        if (m.doc) this.tell({ type: "snapshot-refused", doc: m.doc, reason: m.reason });
        else this.tell({ type: "stopped", reason: m.reason });
        break;
      case "presence": {
        const { doc, peer } = m;
        if (m.author) this.authors.set(peer, m.author);
        const author = this.authors.get(peer) ?? "";
        try {
          const state = this.seal ? this.seal.open(doc, m.state) : m.state;
          this.tell({ type: "presence", doc, author, peer, state });
        } catch (error) {
          console.warn("relay: a cursor could not be read", error);
        }
        break;
      }
      case "left":
        this.tell({ type: "left", doc: m.doc, peer: m.peer });
        break;
      case "pong":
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
      if (!this.unreadable.has(doc) && state.byteLength <= MAX_UPDATE_BYTES) {
        const note = this.noteOf?.(doc, ydoc) ?? null;
        const isBoth = note && state.byteLength + note.byteLength + 4 <= MAX_UPDATE_BYTES;
        const part = isBoth ? squeezeSnapshot(state, note) : squeeze(state);
        const sealed = this.out(doc, part);
        const message = encode({ type: "snapshot", doc, covers: this.seen, state: sealed });
        // The relay would hang up on a larger one; the page keeps its updates instead.
        if (message.byteLength <= this.maxMessageBytes) this.link?.send(message);
        if (!wasOpen) this.shut(doc, ydoc, part);
      } else if (!wasOpen) this.shut(doc, ydoc);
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
