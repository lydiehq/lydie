import { LEVELS } from "./kinds.ts";
import { LOG_OPS } from "./log.ts";
import type { LogDraft, LogRecord } from "./log.ts";

// The wire format. What the relay reads of an update is its header: the document, the sequence
// number it gives it, who sent it, and its length. The bytes after that are opaque to it.
export type Push = { doc: string; update: Uint8Array };
export type Item = { doc: string; author: string; update: Uint8Array };
export type DraftItem = LogDraft & { doc: string };
export type RecordItem = LogRecord & { doc: string };
export type Model = { doc: string; model: number };

// Why the relay did not take something. "atomic": nothing was wrong with this part, another part
// of the same all-or-nothing push was refused.
export const REASONS = ["forbidden", "too-old", "fenced", "invalid", "atomic"] as const;
export type Reason = (typeof REASONS)[number];
// `record`: the log record it is about, or "" for the whole document.
export type Refused = { doc: string; reason: Reason; record: string };

// `model` in `hello` is the highest document model the device can write; `models` in a push raises
// the number of documents it is about to write in a newer one. `fetch` asks for one document whole.
export type ClientMessage =
  | { type: "hello"; since: number; model: number }
  | {
      type: "push";
      ref: number;
      atomic: boolean;
      items: Push[];
      records: DraftItem[];
      models: Model[];
    }
  | { type: "snapshot"; doc: string; covers: number; state: Uint8Array }
  | { type: "presence"; doc: string; state: Uint8Array }
  | { type: "fetch"; doc: string };

// `from` is the head this connection was last told, `head` the one it has now: a connection is
// only sent the documents it may read, so the numbers in between are not all its to see.
// `whole` replaces the device's copy of one document. `models` lists documents this device is too
// old to write. `refused` answers a snapshot, or with no document says why the relay hangs up.
export type RelayMessage =
  | { type: "sync"; head: number; items: Item[]; records: RecordItem[]; gone: string[] }
  | { type: "ack"; ref: number; from: number; head: number; refused: Refused[] }
  | {
      type: "updates";
      from: number;
      head: number;
      items: Item[];
      records: RecordItem[];
      gone: string[];
    }
  | {
      type: "whole";
      doc: string;
      from: number;
      head: number;
      items: Item[];
      records: RecordItem[];
    }
  | { type: "compact"; docs: string[] }
  | { type: "models"; docs: Model[] }
  | { type: "refused"; doc: string; reason: Reason }
  | { type: "presence"; doc: string; author: string; state: Uint8Array };

// 1, 2, 10, 11 and 12 were earlier shapes of hello, push, sync, ack and updates.
const CODES = {
  snapshot: 3,
  presence: 4,
  hello: 5,
  push: 6,
  fetch: 7,
  compact: 13,
  seen: 14,
  sync: 15,
  ack: 16,
  updates: 17,
  whole: 18,
  models: 19,
  refused: 20,
};

const ATOMIC = 1;
const RECORDS = 2;
const MODELS = 4;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export class Writer {
  private buf = new Uint8Array(256);
  private pos = 0;

  private room(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  uint(n: number): this {
    this.room(10);
    while (n >= 0x80) {
      this.buf[this.pos++] = (n % 0x80) | 0x80;
      n = Math.floor(n / 0x80);
    }
    this.buf[this.pos++] = n;
    return this;
  }

  bytes(b: Uint8Array): this {
    this.uint(b.byteLength);
    this.room(b.byteLength);
    this.buf.set(b, this.pos);
    this.pos += b.byteLength;
    return this;
  }

  string(s: string): this {
    return this.bytes(utf8.encode(s));
  }

  strings(list: string[]): this {
    this.uint(list.length);
    for (const s of list) this.string(s);
    return this;
  }

  done(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export class Reader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  uint(): number {
    let n = 0;
    let scale = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      if (b === undefined) throw new Error("truncated message");
      n += (b & 0x7f) * scale;
      if (b < 0x80) return n;
      scale *= 0x80;
    }
  }

  bytes(): Uint8Array {
    const len = this.uint();
    if (this.pos + len > this.buf.length) throw new Error("truncated message");
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  string(): string {
    return fromUtf8.decode(this.bytes());
  }

  strings(): string[] {
    const n = this.uint();
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(this.string());
    return out;
  }
}

function writeList<T>(w: Writer, list: T[], write: (item: T) => void) {
  w.uint(list.length);
  for (const item of list) write(item);
}

function readList<T>(r: Reader, read: () => T): T[] {
  const n = r.uint();
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(read());
  return out;
}

function named<T>(names: readonly T[], code: number): T {
  const name = names[code];
  if (name === undefined) throw new Error(`unknown code ${code}`);
  return name;
}

const writeItems = (w: Writer, items: Item[]) =>
  writeList(w, items, (i) => w.string(i.doc).string(i.author).bytes(i.update));
const readItems = (r: Reader): Item[] =>
  readList(r, () => ({ doc: r.string(), author: r.string(), update: r.bytes() }));

const writeModels = (w: Writer, models: Model[]) =>
  writeList(w, models, (m) => w.string(m.doc).uint(m.model));
const readModels = (r: Reader): Model[] =>
  readList(r, () => ({ doc: r.string(), model: r.uint() }));

export function writeDraft(w: Writer, d: LogDraft) {
  w.uint(LOG_OPS.indexOf(d.op)).string(d.id).string(d.target).bytes(d.payload);
}

export function readDraft(r: Reader): LogDraft {
  return { op: named(LOG_OPS, r.uint()), id: r.string(), target: r.string(), payload: r.bytes() };
}

export function writeRecord(w: Writer, rec: LogRecord) {
  w.uint(rec.seq).string(rec.author).uint(LEVELS.indexOf(rec.level)).uint(rec.time);
  writeDraft(w, rec);
}

export function readRecord(r: Reader): LogRecord {
  const stamp = {
    seq: r.uint(),
    author: r.string(),
    level: named(LEVELS, r.uint()),
    time: r.uint(),
  };
  return { ...stamp, ...readDraft(r) };
}

const writeRecords = (w: Writer, records: RecordItem[]) =>
  writeList(w, records, (rec) => writeRecord(w.string(rec.doc), rec));
const readRecords = (r: Reader): RecordItem[] =>
  readList(r, () => ({ doc: r.string(), ...readRecord(r) }));

export function encode(m: ClientMessage | RelayMessage): Uint8Array {
  const w = new Writer();
  switch (m.type) {
    case "hello":
      w.uint(CODES.hello).uint(m.since).uint(m.model);
      break;
    case "push":
      w.uint(CODES.push).uint(m.ref);
      w.uint(
        (m.atomic ? ATOMIC : 0) | (m.records.length ? RECORDS : 0) | (m.models.length ? MODELS : 0),
      );
      writeList(w, m.items, (i) => w.string(i.doc).bytes(i.update));
      if (m.records.length) writeList(w, m.records, (d) => writeDraft(w.string(d.doc), d));
      if (m.models.length) writeModels(w, m.models);
      break;
    case "snapshot":
      w.uint(CODES.snapshot).string(m.doc).uint(m.covers).bytes(m.state);
      break;
    case "fetch":
      w.uint(CODES.fetch).string(m.doc);
      break;
    case "presence":
      if ("author" in m) w.uint(CODES.seen).string(m.doc).string(m.author).bytes(m.state);
      else w.uint(CODES.presence).string(m.doc).bytes(m.state);
      break;
    case "sync":
      w.uint(CODES.sync).uint(m.head);
      writeItems(w, m.items);
      writeRecords(w, m.records);
      w.strings(m.gone);
      break;
    case "ack":
      w.uint(CODES.ack).uint(m.ref).uint(m.from).uint(m.head);
      writeList(w, m.refused, (x) =>
        w.string(x.doc).uint(REASONS.indexOf(x.reason)).string(x.record),
      );
      break;
    case "updates":
      w.uint(CODES.updates).uint(m.from).uint(m.head);
      writeItems(w, m.items);
      writeRecords(w, m.records);
      w.strings(m.gone);
      break;
    case "whole":
      w.uint(CODES.whole).string(m.doc).uint(m.from).uint(m.head);
      writeItems(w, m.items);
      writeRecords(w, m.records);
      break;
    case "compact":
      w.uint(CODES.compact).strings(m.docs);
      break;
    case "models":
      writeModels(w.uint(CODES.models), m.docs);
      break;
    case "refused":
      w.uint(CODES.refused).string(m.doc).uint(REASONS.indexOf(m.reason));
      break;
  }
  return w.done();
}

export function decodeClient(bytes: Uint8Array): ClientMessage {
  const r = new Reader(bytes);
  const code = r.uint();
  switch (code) {
    case CODES.hello:
      return { type: "hello", since: r.uint(), model: r.uint() };
    case CODES.push: {
      const ref = r.uint();
      const flags = r.uint();
      return {
        type: "push",
        ref,
        atomic: (flags & ATOMIC) !== 0,
        items: readList(r, () => ({ doc: r.string(), update: r.bytes() })),
        records: flags & RECORDS ? readList(r, () => ({ doc: r.string(), ...readDraft(r) })) : [],
        models: flags & MODELS ? readModels(r) : [],
      };
    }
    case CODES.snapshot:
      return { type: "snapshot", doc: r.string(), covers: r.uint(), state: r.bytes() };
    case CODES.presence:
      return { type: "presence", doc: r.string(), state: r.bytes() };
    case CODES.fetch:
      return { type: "fetch", doc: r.string() };
  }
  throw new Error(`unknown client message ${code}`);
}

export function decodeRelay(bytes: Uint8Array): RelayMessage {
  const r = new Reader(bytes);
  const code = r.uint();
  switch (code) {
    case CODES.sync:
      return {
        type: "sync",
        head: r.uint(),
        items: readItems(r),
        records: readRecords(r),
        gone: r.strings(),
      };
    case CODES.ack:
      return {
        type: "ack",
        ref: r.uint(),
        from: r.uint(),
        head: r.uint(),
        refused: readList(r, () => ({
          doc: r.string(),
          reason: named(REASONS, r.uint()),
          record: r.string(),
        })),
      };
    case CODES.updates:
      return {
        type: "updates",
        from: r.uint(),
        head: r.uint(),
        items: readItems(r),
        records: readRecords(r),
        gone: r.strings(),
      };
    case CODES.whole:
      return {
        type: "whole",
        doc: r.string(),
        from: r.uint(),
        head: r.uint(),
        items: readItems(r),
        records: readRecords(r),
      };
    case CODES.compact:
      return { type: "compact", docs: r.strings() };
    case CODES.models:
      return { type: "models", docs: readModels(r) };
    case CODES.refused:
      return { type: "refused", doc: r.string(), reason: named(REASONS, r.uint()) };
    case CODES.seen:
      return { type: "presence", doc: r.string(), author: r.string(), state: r.bytes() };
  }
  throw new Error(`unknown relay message ${code}`);
}
