import { LEVELS } from "./kinds.ts";
import type { Level } from "./kinds.ts";
import { LOG_OPS } from "./log.ts";
import type { LogDraft, LogRecord } from "./log.ts";

// The wire format. What the relay reads of an update is its header: the document, the sequence
// number it gives it, who sent it, and its length. The bytes after that are opaque to it.
export type Push = { doc: string; update: Uint8Array };
export type Item = { doc: string; author: string; update: Uint8Array };
export type DraftItem = LogDraft & { doc: string };
export type RecordItem = LogRecord & { doc: string };
export type Model = { doc: string; model: number };

// What the device may do with a page and what belongs to it.
export type PageLevel = { page: string; level: Level };

// The largest message a relay takes. A device splits what it has to send (`SyncClient`).
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
// And the most a push may hold: updates, and records of logs. A device splits by these too.
export const MAX_PUSH_PARTS = 20_000;
export const MAX_PUSH_RECORDS = 1_000;
// The newest document model there is.
export const MODEL = 1;

// Why a connection ended, as WebSocket close codes. A device may come back after any of them but
// `signedOut` (its token is not good, or the session ended) and `noAccess` (not in this workspace).
export const CLOSE = {
  invalid: 1008,
  failed: 1011,
  restart: 1012,
  again: 1013,
  signedOut: 4401,
  noAccess: 4403,
} as const;

// Why the relay did not take something. "atomic": nothing was wrong with this part, another part
// of the same all-or-nothing push was refused.
export const REASONS = ["forbidden", "too-old", "fenced", "invalid", "atomic"] as const;
export type Reason = (typeof REASONS)[number];
// `record`: the log record it is about, or "" for the whole document.
export type Refused = { doc: string; reason: Reason; record: string };

// `model` in `hello` is the highest document model the device can write; `models` in a push raises
// the number of documents it is about to write in a newer one. `fetch` asks for one document whole.
// `ping` is answered with `pong` at once: a connection can be dead without either end being told.
// `history` names the giving out of numbers that `since` is one of, as the last `sync` did ("" when
// the device was never told). `partly`: the last `sync` was cut off, and of the documents up to and
// with `upTo` (by id) the device has everything up to `head` instead.
export type Partly = { upTo: string; head: number };
export type ClientMessage =
  | { type: "hello"; history: string; since: number; model: number; partly: Partly | null }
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
  | { type: "fetch"; doc: string }
  | { type: "ping" };

// `from` is the head this connection was last told, `head` the one it has now: a connection is
// only sent the documents it may read, so the numbers in between are not all its to see.
// In `sync`, `user` is who this device is, as `author` names people, and `from` is how much of `since` the relay knows: a relay that lost its log goes on in
// another `history`, and has nothing of what this device was told or acknowledged after `from`.
// What a device lacks comes in parts, documents in the order of their ids: `sync`, and as long as one
// was not `isLast`, `more`. `upTo` is the last document that is complete by now, "" when none is.
// `whole` replaces the device's copy of one document. `models` lists documents this device is too
// old to write. `refused` answers a snapshot, or with no document says why the relay hangs up.
// `levels` names the pages whose level this connection was not told yet; in `sync` it is the
// exceptions, and `level` holds for every other page the device has. "none": there are no others, the
// relay named every page it has. It does after a loss, when it may not have some that the device has.
// `peer` is a number for a connection, so that `left` can say whose presence ended with it. `author` is
// said once for each and "" after that.
export type RelayMessage =
  | {
      type: "sync";
      user: string;
      history: string;
      from: number;
      head: number;
      items: Item[];
      records: RecordItem[];
      gone: string[];
      level: Level;
      levels: PageLevel[];
      upTo: string;
      isLast: boolean;
    }
  | { type: "more"; upTo: string; isLast: boolean; items: Item[]; records: RecordItem[] }
  | { type: "ack"; ref: number; from: number; head: number; refused: Refused[] }
  | {
      type: "updates";
      from: number;
      head: number;
      items: Item[];
      records: RecordItem[];
      gone: string[];
      levels: PageLevel[];
    }
  | {
      type: "whole";
      doc: string;
      level: Level;
      from: number;
      head: number;
      items: Item[];
      records: RecordItem[];
    }
  | { type: "compact"; docs: string[] }
  | { type: "models"; docs: Model[] }
  | { type: "refused"; doc: string; reason: Reason }
  | { type: "presence"; doc: string; author: string; peer: number; state: Uint8Array }
  | { type: "left"; doc: string; peer: number }
  | { type: "pong" };

// The others below 31 were earlier shapes of these.
const CODES = {
  ping: 8,
  pong: 26,
  hello: 31,
  push: 32,
  snapshot: 33,
  presence: 34,
  fetch: 35,
  compact: 36,
  ack: 37,
  models: 38,
  refused: 39,
  updates: 40,
  whole: 41,
  seen: 42,
  left: 43,
  sync: 44,
  more: 45,
};

const ATOMIC = 1;
const RECORDS = 2;
const MODELS = 4;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

// A document's id is written once in a message or an object, and is a number after that. The first
// number says how it is spelled out: a page or its comments with a UUID, or any other.
const PAGE = 0;
const THREADS = 1;
const OTHER = 2;
const NEW_IDS = 3;
const UUID = /^(threads:)?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/;
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
// "threads:" and a page's id; a history and a record's id are shorter.
const MAX_NAME_BYTES = 136;

export class Writer {
  private buf = new Uint8Array(256);
  private pos = 0;
  private readonly ids = new Map<string, number>();
  private readonly names = new Map<string, number>();

  private room(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  uint(n: number): this {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not a count: ${n}`);
    this.room(8);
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

  id(id: string): this {
    const known = this.ids.get(id);
    if (known !== undefined) return this.uint(known + NEW_IDS);
    this.ids.set(id, this.ids.size);
    const parts = UUID.exec(id);
    if (!parts) return this.uint(OTHER).string(id);
    this.uint(parts[1] ? THREADS : PAGE).room(16);
    const hex = parts.slice(2).join("");
    for (let i = 0; i < 32; i += 2) this.buf[this.pos++] = parseInt(hex.slice(i, i + 2), 16);
    return this;
  }

  // Of a person, or whatever else is there more than once.
  name(name: string): this {
    const known = this.names.get(name);
    if (known !== undefined) return this.uint(known + 1);
    this.names.set(name, this.names.size);
    return this.uint(0).string(name);
  }

  done(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

function known(list: string[], index: number): string {
  const name = list[index];
  if (name === undefined) throw new Error("a name that was not said");
  return name;
}

// Throws on anything that is not whole and within bounds. What comes from the other end is decided on
// by comparing numbers, and every comparison with NaN is false.
export class Reader {
  private readonly ids: string[] = [];
  private readonly names: string[] = [];
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get left(): number {
    return this.buf.length - this.pos;
  }

  end(): void {
    if (this.left) throw new Error("bytes after the message");
  }

  uint(): number {
    let n = 0;
    let scale = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      if (b === undefined) throw new Error("truncated message");
      n += (b & 0x7f) * scale;
      if (n > Number.MAX_SAFE_INTEGER) throw new Error("number out of range");
      if (b < 0x80) return n;
      scale *= 0x80;
      if (scale > Number.MAX_SAFE_INTEGER) throw new Error("number out of range");
    }
  }

  bytes(): Uint8Array {
    const len = this.uint();
    if (len > this.left) throw new Error("truncated message");
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  string(): string {
    return fromUtf8.decode(this.bytes());
  }

  id(): string {
    const how = this.uint();
    if (how >= NEW_IDS) return known(this.ids, how - NEW_IDS);
    const id = how === OTHER ? this.string() : (how === THREADS ? "threads:" : "") + this.uuid();
    if (id.length > MAX_NAME_BYTES) throw new Error("longer than an id can be");
    this.ids.push(id);
    return id;
  }

  private uuid(): string {
    if (this.left < 16) throw new Error("truncated message");
    const { buf, pos } = this;
    const hex = (from: number, to: number) => {
      let out = "";
      for (let i = from; i < to; i++) out += HEX[buf[pos + i]!];
      return out;
    };
    this.pos += 16;
    return `${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}`;
  }

  name(): string {
    const index = this.uint();
    if (index) return known(this.names, index - 1);
    const name = this.string();
    this.names.push(name);
    return name;
  }

  // The number that comes next, left where it is.
  peek(): number {
    const { pos } = this;
    const n = this.uint();
    this.pos = pos;
    return n;
  }

  // How many of something follow; each takes a byte at least.
  count(): number {
    const n = this.uint();
    if (n > this.left) throw new Error("too many for the message's length");
    return n;
  }

  strings(): string[] {
    const n = this.count();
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
  const n = r.count();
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
  writeList(w, items, (i) => w.id(i.doc).name(i.author).bytes(i.update));
const readItems = (r: Reader): Item[] =>
  readList(r, () => ({ doc: r.id(), author: r.name(), update: r.bytes() }));

const writeModels = (w: Writer, models: Model[]) =>
  writeList(w, models, (m) => w.id(m.doc).uint(m.model));
const readModels = (r: Reader): Model[] => readList(r, () => ({ doc: r.id(), model: r.uint() }));

const writeLevels = (w: Writer, levels: PageLevel[]) =>
  writeList(w, levels, (l) => w.id(l.page).uint(LEVELS.indexOf(l.level)));
const readLevel = (r: Reader): Level => named(LEVELS, r.uint());
const readLevels = (r: Reader): PageLevel[] =>
  readList(r, () => ({ page: r.id(), level: readLevel(r) }));

export function writeDraft(w: Writer, d: LogDraft) {
  w.uint(LOG_OPS.indexOf(d.op)).string(d.id).name(d.target).bytes(d.payload);
}

export function readDraft(r: Reader): LogDraft {
  return { op: named(LOG_OPS, r.uint()), id: r.string(), target: r.name(), payload: r.bytes() };
}

export function writeRecord(w: Writer, rec: LogRecord) {
  w.uint(rec.seq).name(rec.author).uint(LEVELS.indexOf(rec.level)).uint(rec.time);
  writeDraft(w, rec);
}

export function readRecord(r: Reader): LogRecord {
  const stamp = {
    seq: r.uint(),
    author: r.name(),
    level: readLevel(r),
    time: r.uint(),
  };
  return { ...stamp, ...readDraft(r) };
}

const writeIds = (w: Writer, ids: string[]) => writeList(w, ids, (id) => w.id(id));
const readIds = (r: Reader): string[] => readList(r, () => r.id());

const writeRecords = (w: Writer, records: RecordItem[]) =>
  writeList(w, records, (rec) => writeRecord(w.id(rec.doc), rec));
const readRecords = (r: Reader): RecordItem[] =>
  readList(r, () => ({ doc: r.id(), ...readRecord(r) }));

type Part = Pick<Extract<RelayMessage, { type: "more" }>, "upTo" | "isLast" | "items" | "records">;

function writePart(w: Writer, { upTo, isLast, items, records }: Part) {
  writeItems(w.id(upTo).uint(isLast ? 1 : 0), items);
  writeRecords(w, records);
}

function readPart(r: Reader): Part {
  const [upTo, isLast] = [r.id(), r.uint() === 1];
  return { upTo, isLast, items: readItems(r), records: readRecords(r) };
}

export function encode(m: ClientMessage | RelayMessage): Uint8Array {
  const w = new Writer();
  switch (m.type) {
    case "hello":
      w.uint(CODES.hello).string(m.history).uint(m.since).uint(m.model);
      writeList(w, m.partly ? [m.partly] : [], (p) => w.id(p.upTo).uint(p.head));
      break;
    case "push":
      w.uint(CODES.push).uint(m.ref);
      w.uint(
        (m.atomic ? ATOMIC : 0) | (m.records.length ? RECORDS : 0) | (m.models.length ? MODELS : 0),
      );
      writeList(w, m.items, (i) => w.id(i.doc).bytes(i.update));
      if (m.records.length) writeList(w, m.records, (d) => writeDraft(w.id(d.doc), d));
      if (m.models.length) writeModels(w, m.models);
      break;
    case "snapshot":
      w.uint(CODES.snapshot).id(m.doc).uint(m.covers).bytes(m.state);
      break;
    case "fetch":
      w.uint(CODES.fetch).id(m.doc);
      break;
    case "presence":
      if ("author" in m) {
        w.uint(CODES.seen).id(m.doc).string(m.author).uint(m.peer).bytes(m.state);
      } else w.uint(CODES.presence).id(m.doc).bytes(m.state);
      break;
    case "sync":
      w.uint(CODES.sync).string(m.user).string(m.history).uint(m.from).uint(m.head);
      writeIds(w.uint(LEVELS.indexOf(m.level)), m.gone);
      writeLevels(w, m.levels);
      writePart(w, m);
      break;
    case "more":
      writePart(w.uint(CODES.more), m);
      break;
    case "ack":
      w.uint(CODES.ack).uint(m.ref).uint(m.from).uint(m.head);
      writeList(w, m.refused, (x) => w.id(x.doc).uint(REASONS.indexOf(x.reason)).string(x.record));
      break;
    case "updates":
      w.uint(CODES.updates).uint(m.from).uint(m.head);
      writeItems(w, m.items);
      writeRecords(w, m.records);
      writeIds(w, m.gone);
      writeLevels(w, m.levels);
      break;
    case "whole":
      w.uint(CODES.whole).id(m.doc).uint(LEVELS.indexOf(m.level)).uint(m.from).uint(m.head);
      writeItems(w, m.items);
      writeRecords(w, m.records);
      break;
    case "compact":
      writeIds(w.uint(CODES.compact), m.docs);
      break;
    case "models":
      writeModels(w.uint(CODES.models), m.docs);
      break;
    case "refused":
      w.uint(CODES.refused).id(m.doc).uint(REASONS.indexOf(m.reason));
      break;
    case "left":
      w.uint(CODES.left).id(m.doc).uint(m.peer);
      break;
    case "ping":
    case "pong":
      w.uint(CODES[m.type]);
      break;
  }
  return w.done();
}

function readName(r: Reader): string {
  const name = r.string();
  if (name.length > MAX_NAME_BYTES) throw new Error("a name longer than an id can be");
  return name;
}

function atMost<T>(limit: number, list: () => T[], r: Reader): T[] {
  if (r.peek() > limit) throw new Error("more than a message may have");
  return list();
}

export function decodeClient(bytes: Uint8Array): ClientMessage {
  const r = new Reader(bytes);
  const message = readClient(r);
  r.end();
  return message;
}

function readClient(r: Reader): ClientMessage {
  const code = r.uint();
  switch (code) {
    case CODES.hello:
      return {
        type: "hello",
        history: readName(r),
        since: r.uint(),
        model: r.uint(),
        partly:
          atMost(1, () => readList(r, () => ({ upTo: r.id(), head: r.uint() })), r)[0] ?? null,
      };
    case CODES.push: {
      const ref = r.uint();
      const flags = r.uint();
      const items = () => readList(r, () => ({ doc: r.id(), update: r.bytes() }));
      const records = () => readList(r, () => ({ doc: r.id(), ...readPushed(r) }));
      const models = () => readList(r, () => ({ doc: r.id(), model: r.uint() }));
      return {
        type: "push",
        ref,
        atomic: (flags & ATOMIC) !== 0,
        items: atMost(MAX_PUSH_PARTS, items, r),
        records: flags & RECORDS ? atMost(MAX_PUSH_RECORDS, records, r) : [],
        models: flags & MODELS ? atMost(MAX_PUSH_PARTS, models, r) : [],
      };
    }
    case CODES.snapshot:
      return { type: "snapshot", doc: r.id(), covers: r.uint(), state: r.bytes() };
    case CODES.presence:
      return { type: "presence", doc: r.id(), state: r.bytes() };
    case CODES.fetch:
      return { type: "fetch", doc: r.id() };
    case CODES.ping:
      return { type: "ping" };
  }
  throw new Error(`unknown client message ${code}`);
}

function readPushed(r: Reader): LogDraft {
  const draft = readDraft(r);
  if (Math.max(draft.id.length, draft.target.length) > MAX_NAME_BYTES) {
    throw new Error("a name longer than an id can be");
  }
  return draft;
}

export function decodeRelay(bytes: Uint8Array): RelayMessage {
  const r = new Reader(bytes);
  const code = r.uint();
  switch (code) {
    case CODES.sync:
      return {
        type: "sync",
        user: r.string(),
        history: r.string(),
        from: r.uint(),
        head: r.uint(),
        level: readLevel(r),
        gone: readIds(r),
        levels: readLevels(r),
        ...readPart(r),
      };
    case CODES.more:
      return { type: "more", ...readPart(r) };
    case CODES.ack:
      return {
        type: "ack",
        ref: r.uint(),
        from: r.uint(),
        head: r.uint(),
        refused: readList(r, () => ({
          doc: r.id(),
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
        gone: readIds(r),
        levels: readLevels(r),
      };
    case CODES.whole:
      return {
        type: "whole",
        doc: r.id(),
        level: readLevel(r),
        from: r.uint(),
        head: r.uint(),
        items: readItems(r),
        records: readRecords(r),
      };
    case CODES.compact:
      return { type: "compact", docs: readIds(r) };
    case CODES.models:
      return { type: "models", docs: readModels(r) };
    case CODES.refused:
      return { type: "refused", doc: r.id(), reason: named(REASONS, r.uint()) };
    case CODES.seen:
      return {
        type: "presence",
        doc: r.id(),
        author: r.string(),
        peer: r.uint(),
        state: r.bytes(),
      };
    case CODES.left:
      return { type: "left", doc: r.id(), peer: r.uint() };
    case CODES.pong:
      return { type: "pong" };
  }
  throw new Error(`unknown relay message ${code}`);
}
