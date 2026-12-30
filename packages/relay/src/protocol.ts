// The wire format. What the relay reads of an update is its header: the document, the sequence
// number it gives it, who sent it, and its length. The bytes after that are opaque to it.
export type Push = { doc: string; update: Uint8Array };
export type Item = { doc: string; author: string; update: Uint8Array };

export type ClientMessage =
  | { type: "hello"; since: number }
  | { type: "push"; ref: number; items: Push[] }
  | { type: "snapshot"; doc: string; covers: number; state: Uint8Array }
  | { type: "presence"; doc: string; state: Uint8Array };

// `from` is the head this connection was last told, `head` the one it has now: a connection is
// only sent the documents it may read, so the numbers in between are not all its to see.
export type RelayMessage =
  | { type: "sync"; head: number; items: Item[]; gone: string[] }
  | { type: "ack"; ref: number; from: number; head: number; refused: string[] }
  | { type: "updates"; from: number; head: number; items: Item[]; gone: string[] }
  | { type: "compact"; docs: string[] }
  | { type: "presence"; doc: string; author: string; state: Uint8Array };

const CODES = {
  hello: 1,
  push: 2,
  snapshot: 3,
  presence: 4,
  sync: 10,
  ack: 11,
  updates: 12,
  compact: 13,
  seen: 14,
};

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

function writeItems(w: Writer, items: Item[]) {
  w.uint(items.length);
  for (const i of items) w.string(i.doc).string(i.author).bytes(i.update);
}

function readItems(r: Reader): Item[] {
  const n = r.uint();
  const items: Item[] = [];
  for (let i = 0; i < n; i++) {
    items.push({ doc: r.string(), author: r.string(), update: r.bytes() });
  }
  return items;
}

export function encode(m: ClientMessage | RelayMessage): Uint8Array {
  const w = new Writer();
  switch (m.type) {
    case "hello":
      w.uint(CODES.hello).uint(m.since);
      break;
    case "push":
      w.uint(CODES.push).uint(m.ref).uint(m.items.length);
      for (const i of m.items) w.string(i.doc).bytes(i.update);
      break;
    case "snapshot":
      w.uint(CODES.snapshot).string(m.doc).uint(m.covers).bytes(m.state);
      break;
    case "presence":
      if ("author" in m) w.uint(CODES.seen).string(m.doc).string(m.author).bytes(m.state);
      else w.uint(CODES.presence).string(m.doc).bytes(m.state);
      break;
    case "sync":
      w.uint(CODES.sync).uint(m.head);
      writeItems(w, m.items);
      w.strings(m.gone);
      break;
    case "ack":
      w.uint(CODES.ack).uint(m.ref).uint(m.from).uint(m.head).strings(m.refused);
      break;
    case "updates":
      w.uint(CODES.updates).uint(m.from).uint(m.head);
      writeItems(w, m.items);
      w.strings(m.gone);
      break;
    case "compact":
      w.uint(CODES.compact).strings(m.docs);
      break;
  }
  return w.done();
}

export function decodeClient(bytes: Uint8Array): ClientMessage {
  const r = new Reader(bytes);
  const code = r.uint();
  if (code === CODES.hello) return { type: "hello", since: r.uint() };
  if (code === CODES.push) {
    const ref = r.uint();
    const n = r.uint();
    const items: Push[] = [];
    for (let i = 0; i < n; i++) items.push({ doc: r.string(), update: r.bytes() });
    return { type: "push", ref, items };
  }
  if (code === CODES.snapshot) {
    return { type: "snapshot", doc: r.string(), covers: r.uint(), state: r.bytes() };
  }
  if (code === CODES.presence) return { type: "presence", doc: r.string(), state: r.bytes() };
  throw new Error(`unknown client message ${code}`);
}

export function decodeRelay(bytes: Uint8Array): RelayMessage {
  const r = new Reader(bytes);
  const code = r.uint();
  if (code === CODES.sync)
    return { type: "sync", head: r.uint(), items: readItems(r), gone: r.strings() };
  if (code === CODES.ack) {
    return { type: "ack", ref: r.uint(), from: r.uint(), head: r.uint(), refused: r.strings() };
  }
  if (code === CODES.updates) {
    return {
      type: "updates",
      from: r.uint(),
      head: r.uint(),
      items: readItems(r),
      gone: r.strings(),
    };
  }
  if (code === CODES.compact) return { type: "compact", docs: r.strings() };
  if (code === CODES.seen) {
    return { type: "presence", doc: r.string(), author: r.string(), state: r.bytes() };
  }
  throw new Error(`unknown relay message ${code}`);
}
