import { atLeast, docsOf, kindOf } from "../src/kinds.ts";
import type { Level } from "../src/kinds.ts";
import { mayChange, redact } from "../src/log.ts";
import type { LogRecord } from "../src/log.ts";
import { CLOSE, decodeClient, encode, MAX_MESSAGE_BYTES } from "../src/protocol.ts";
import type {
  ClientMessage,
  DraftItem,
  Item,
  Reason,
  RecordItem,
  Refused,
  RelayMessage,
} from "../src/protocol.ts";
import type { Link, Transport } from "../src/transport.ts";

type RelayLink = { send: Link["send"]; close(code?: number, reason?: string): void };
type Entry = Item & { seq: number };
type Peer = {
  id: number;
  user: string;
  link: RelayLink;
  model: number;
  told: number;
  isGreeted: boolean;
  // Pages whose level it was told, and that level.
  levels: Map<string, Level>;
  // Documents it was refused a change to and has not fetched since.
  stale: Map<string, Reason>;
  // Documents others were shown its presence in.
  present: Set<string>;
  // Peers it was told the author of.
  met: Set<number>;
  asked: Set<string>;
};
type Push = Extract<ClientMessage, { type: "push" }>;

// A relay for tests: one workspace in memory, where everyone may write unless told otherwise. It
// speaks the protocol and nothing more: nothing is stored, replaced snapshots are not kept, and who
// connects is taken at their word.
export class TestRelay {
  head = 0;
  // Numbers are given out in a history; `lose` starts another.
  history = "test-1";
  private forks = new Map<string, number>();
  // How many pushes were not taken whole.
  refusals = 0;
  private log: Entry[] = [];
  private records: RecordItem[] = [];
  private models = new Map<string, number>();
  private peers = new Set<Peer>();
  private levels = new Map<string, { level: Level; since: number }>();
  private cutOff = new Map<string, number | undefined>();
  // The number a document was last restored at: a copy from before it is replaced, not added to.
  private resets = new Map<string, number>();
  private nextPeer = 1;

  constructor(
    private readonly compactAfter = 32,
    // What a device lacks is sent in parts of about this many bytes.
    public partBytes = 1024 * 1024,
  ) {}

  setLevel(user: string, page: string, level: Level) {
    const before = this.can(user, page);
    const flips = atLeast(before.level, "view") !== atLeast(level, "view");
    const since = flips ? ++this.head : before.since;
    this.levels.set(`${user}\n${page}`, { level, since });
    const docs = docsOf(page).filter((doc) => this.has(doc));
    for (const peer of this.peers) {
      if (peer.user !== user || !docs.length) continue;
      const readable = atLeast(level, "view");
      if (readable && flips) {
        this.update(peer, this.all(docs), this.recordsOf(docs));
        this.sayTooOld(peer, docs);
      } else if (readable) this.update(peer, [], [], [], [page]);
      else {
        this.update(peer, [], [], docs);
        peer.levels.delete(page);
        for (const doc of docs) this.leave(peer, doc);
      }
    }
  }

  // Drops a user's connections, with a close code if given, and takes no new ones until `restore`.
  cut(user: string, code?: number) {
    this.cutOff.set(user, code);
    for (const peer of [...this.peers]) if (peer.user === user) peer.link.close(code);
  }

  restore(user: string) {
    this.cutOff.delete(user);
  }

  // Forgets everything after number `through`, as a relay does that lost the disk its log was on, and
  // hangs up on everyone.
  lose(through: number) {
    this.log = this.log.filter((e) => e.seq <= through);
    this.records = this.records.filter((r) => r.seq <= through);
    for (const [history, until] of this.forks) this.forks.set(history, Math.min(until, through));
    this.forks.set(this.history, through);
    this.history = `test-${this.forks.size + 1}`;
    this.head = through;
    for (const peer of [...this.peers]) peer.link.close(CLOSE.restart);
  }

  // Takes someone's updates out of a document, as an operator does with one that devices cannot read.
  takeOut(doc: string, author: string) {
    this.log = this.log.filter((e) => e.doc !== doc || e.author !== author);
    this.resets.set(doc, ++this.head);
    for (const peer of this.peers) {
      if (peer.isGreeted && this.reads(peer, doc)) this.sendWhole(peer, doc);
    }
  }

  private can(user: string, page: string) {
    return this.levels.get(`${user}\n${page}`) ?? { level: "full" as const, since: 0 };
  }

  private levelOf(user: string, doc: string): Level {
    const kind = kindOf(doc);
    return kind ? this.can(user, kind.page).level : "none";
  }

  private reads(peer: Peer, doc: string) {
    return atLeast(this.levelOf(peer.user, doc), "view");
  }

  private has(doc: string) {
    return this.log.some((e) => e.doc === doc) || this.records.some((r) => r.doc === doc);
  }

  private all(docs: string[]) {
    return this.log.filter(({ doc }) => docs.includes(doc));
  }

  private recordsOf(docs: string[]) {
    return this.records.filter(({ doc }) => docs.includes(doc));
  }

  private send(peer: Peer, message: RelayMessage) {
    peer.link.send(encode(message));
  }

  // Of these documents' pages, the levels this connection was not told yet.
  private news(peer: Peer, docs: Iterable<string>) {
    const pages = new Set([...docs].map((doc) => kindOf(doc)!.page));
    return [...pages].flatMap((page) => {
      const { level } = this.can(peer.user, page);
      if (peer.levels.get(page) === level) return [];
      peer.levels.set(page, level);
      return [{ page, level }];
    });
  }

  private update(
    peer: Peer,
    items: Item[],
    records: RecordItem[] = [],
    gone: string[] = [],
    of: Iterable<string> = [...items, ...records].map(({ doc }) => doc),
  ) {
    if (!peer.isGreeted) return;
    const [levels, from] = [this.news(peer, of), peer.told];
    peer.told = this.head;
    this.send(peer, { type: "updates", from, head: this.head, items, records, gone, levels });
  }

  connect(user: string, link: RelayLink) {
    const peer: Peer = {
      id: this.nextPeer++,
      user,
      link,
      model: 1,
      told: 0,
      isGreeted: false,
      levels: new Map(),
      stale: new Map(),
      present: new Set(),
      met: new Set(),
      asked: new Set(),
    };
    this.peers.add(peer);
    return {
      receive: (bytes: Uint8Array) => {
        if (!this.peers.has(peer)) return;
        let message: ClientMessage;
        try {
          message = decodeClient(bytes);
        } catch {
          return link.close(CLOSE.invalid, "invalid");
        }
        this.handle(peer, message);
      },
      close: () => {
        if (!this.peers.delete(peer)) return;
        for (const doc of peer.present) this.leave(peer, doc);
      },
    };
  }

  private leave(peer: Peer, doc: string) {
    if (!peer.present.delete(doc)) return;
    for (const other of this.peers) {
      if (other !== peer && other.isGreeted && this.reads(other, doc)) {
        this.send(other, { type: "left", doc, peer: peer.id });
      }
    }
  }

  private handle(peer: Peer, m: ClientMessage) {
    switch (m.type) {
      case "hello":
        return this.greet(peer, m);
      case "ping":
        return this.send(peer, { type: "pong" });
      case "presence":
        if (!this.reads(peer, m.doc) || !this.has(m.doc)) return;
        peer.present.add(m.doc);
        for (const other of this.peers) {
          if (other === peer || !other.isGreeted || !this.reads(other, m.doc)) continue;
          const author = other.met.has(peer.id) ? "" : peer.user;
          other.met.add(peer.id);
          this.send(other, { ...m, author, peer: peer.id });
        }
        return;
      case "fetch": {
        if (!this.reads(peer, m.doc)) return this.update(peer, [], [], [m.doc]);
        return this.sendWhole(peer, m.doc);
      }
      case "push":
        return this.push(peer, m);
      case "snapshot": {
        peer.asked.delete(m.doc);
        const reason = this.refusal(peer, m.doc) ?? (m.covers > peer.told ? "invalid" : null);
        if (reason) return this.send(peer, { type: "refused", doc: m.doc, reason });
        const kept = this.log.filter(({ doc, seq }) => doc !== m.doc || seq > m.covers);
        const snapshot = { doc: m.doc, author: peer.user, update: m.state.slice(), seq: m.covers };
        this.log = [snapshot, ...kept];
        return;
      }
    }
  }

  private sendWhole(peer: Peer, doc: string) {
    peer.stale.delete(doc);
    const { page } = kindOf(doc)!;
    const { level } = this.can(peer.user, page);
    peer.levels.set(page, level);
    const [items, records] = [this.all([doc]), this.recordsOf([doc])];
    const { head } = this;
    const from = peer.told;
    peer.told = head;
    this.send(peer, { type: "whole", doc, level, from, head, items, records });
    this.sayTooOld(peer, [doc]);
  }

  private greet(peer: Peer, hello: Extract<ClientMessage, { type: "hello" }>) {
    const { user } = peer;
    const { history, model } = hello;
    const known = history === this.history ? this.head : (this.forks.get(history) ?? 0);
    const since =
      history === this.history && hello.since > known ? 0 : Math.min(hello.since, known);
    const partly = history === this.history ? hello.partly : null;
    const has = (doc: string) => (partly && doc <= partly.upTo ? partly.head : since);
    const reset = (doc: string) => has(doc) > 0 && (this.resets.get(doc) ?? 0) > has(doc);
    const isNew = ({ seq, doc }: { seq: number; doc: string }) =>
      this.reads(peer, doc) &&
      !reset(doc) &&
      (seq > has(doc) || this.can(user, kindOf(doc)!.page).since > has(doc));
    const gone = [...this.levels].flatMap(([key, { level, since: at }]) => {
      const [who, page] = key.split("\n") as [string, string];
      if (who !== user || at <= since || atLeast(level, "view")) return [];
      return docsOf(page).filter((doc) => this.has(doc));
    });
    const docs = [...new Set([...this.log, ...this.records].map(({ doc }) => doc))];
    const mine = docs.filter((doc) => this.reads(peer, doc));
    peer.model = model;
    peer.levels.clear();
    const isLoss = since < hello.since;
    const levels = this.news(peer, mine).filter(({ level }) => isLoss || level !== "full");
    peer.isGreeted = true;
    peer.told = this.head;
    const parts: Extract<RelayMessage, { type: "more" }>[] = [];
    let part = { items: [] as Item[], records: [] as RecordItem[] };
    let [bytes, upTo] = [0, ""];
    const end = (isLast: boolean) => {
      parts.push({ type: "more", upTo, isLast, ...part });
      [part, bytes] = [{ items: [], records: [] }, 0];
    };
    for (const doc of mine.sort()) {
      for (const item of this.log.filter((e) => e.doc === doc && isNew(e))) {
        if (bytes > this.partBytes) end(false);
        part.items.push(item);
        bytes += item.update.byteLength;
      }
      part.records.push(...this.records.filter((r) => r.doc === doc && isNew(r)));
      upTo = doc;
    }
    end(true);
    const [first, ...rest] = parts;
    const about = { user, history: this.history, from: since, head: this.head, gone, levels };
    this.send(peer, { ...first!, ...about, type: "sync", level: isLoss ? "none" : "full" });
    for (const more of rest) this.send(peer, more);
    for (const doc of mine.filter(reset)) this.sendWhole(peer, doc);
    this.sayTooOld(peer, mine);
  }

  private sayTooOld(peer: Peer, docs: string[]) {
    const newer = docs.flatMap((doc) => {
      const model = this.models.get(doc) ?? 1;
      return model > peer.model ? [{ doc, model }] : [];
    });
    if (newer.length) this.send(peer, { type: "models", docs: newer });
  }

  private refusal(peer: Peer, doc: string): Reason | null {
    const kind = kindOf(doc);
    if (!kind) return "invalid";
    if (!atLeast(this.levelOf(peer.user, doc), kind.write)) return "forbidden";
    if ((this.models.get(doc) ?? 1) > peer.model) return "too-old";
    return peer.stale.get(doc) ?? null;
  }

  // Why a record is not taken; "stored" when it already was.
  private judge(peer: Peer, d: DraftItem, before: RecordItem[]): Reason | "stored" | null {
    const refusal = kindOf(d.doc)?.log ? this.refusal(peer, d.doc) : "invalid";
    if (refusal) return refusal;
    const log = before.filter(({ doc }) => doc === d.doc);
    if (log.some((r) => r.id === d.id)) return "stored";
    if (d.op === "create") return null;
    if (d.op === "resolve" || d.op === "reopen") {
      return log.some((r) => r.op === "create" && r.target === d.target) ? null : "invalid";
    }
    const comment = log.find((r) => r.op === "create" && r.id === d.target);
    if (!comment) return "invalid";
    const by = { author: peer.user, level: this.levelOf(peer.user, d.doc) };
    return mayChange(d.op, by, comment) ? null : "forbidden";
  }

  private push(peer: Peer, m: Push) {
    const reasons = new Map<string, Reason>();
    for (const { doc } of m.models) {
      const reason = kindOf(doc)?.log ? "invalid" : this.refusal(peer, doc);
      if (reason) reasons.set(doc, reason);
    }
    for (const { doc, update } of m.items) {
      const reason = this.refusal(peer, doc) ?? (update.byteLength ? null : "invalid");
      if (reason) reasons.set(doc, reason);
    }
    const refused: Refused[] = [];
    let taken: RecordItem[] = [];
    for (const d of m.records) {
      const verdict = this.judge(peer, d, [...this.records, ...taken]);
      if (verdict === "stored") continue;
      if (verdict) refused.push({ doc: d.doc, reason: verdict, record: d.id });
      else {
        const isGone = this.records.some(
          (r) => r.doc === d.doc && r.op === "delete" && r.target === d.target,
        );
        const payload = d.op === "edit" && isGone ? new Uint8Array() : d.payload.slice();
        const level = this.levelOf(peer.user, d.doc);
        taken.push({ ...d, payload, author: peer.user, level, seq: 0, time: Date.now() });
      }
    }
    const isWhole = !reasons.size && !refused.length;
    if (m.atomic && !isWhole) {
      for (const { doc } of [...m.items, ...m.models]) {
        if (!reasons.has(doc)) reasons.set(doc, "atomic");
      }
      for (const d of taken) refused.push({ doc: d.doc, reason: "atomic", record: d.id });
      taken = [];
    }
    if (!isWhole) this.refusals++;
    for (const [doc, reason] of reasons) {
      refused.push({ doc, reason, record: "" });
      peer.stale.set(doc, reason);
    }

    const raised = m.models.filter(({ doc }) => !reasons.has(doc));
    for (const { doc, model } of raised) {
      this.head++;
      this.models.set(doc, Math.max(model, this.models.get(doc) ?? 1));
    }
    const items = m.items
      .filter(({ doc }) => !reasons.has(doc))
      .map(({ doc, update }) => ({
        doc,
        author: peer.user,
        update: update.slice(),
        seq: ++this.head,
      }));
    this.log.push(...items);
    for (const record of taken) {
      record.seq = ++this.head;
      this.records.push(record);
      if (record.op !== "delete") continue;
      redact(this.records.filter((r) => r.doc === record.doc) as LogRecord[], record.target);
    }

    const docs = [...new Set([...items, ...taken].map(({ doc }) => doc))];
    const isUntold = docs.some((doc) => !peer.levels.has(kindOf(doc)!.page));
    if (taken.length || isUntold) this.update(peer, [], taken, [], docs);
    this.send(peer, { type: "ack", ref: m.ref, from: peer.told, head: this.head, refused });
    peer.told = this.head;
    for (const other of this.peers) {
      if (!other.isGreeted) continue;
      const see = ({ doc }: { doc: string }) => this.reads(other, doc);
      const [theirs, said] = [items.filter(see), taken.filter(see)];
      if (other !== peer && (theirs.length || said.length)) this.update(other, theirs, said);
      if (raised.length)
        this.sayTooOld(
          other,
          raised.filter(see).map(({ doc }) => doc),
        );
    }
    const due = [...new Set(items.map(({ doc }) => doc))].filter(
      (doc) => !peer.asked.has(doc) && this.all([doc]).length > this.compactAfter,
    );
    for (const doc of due) peer.asked.add(doc);
    if (due.length) this.send(peer, { type: "compact", docs: due });
  }

  // Connects a client in this process. Messages arrive in order, each on a later task.
  transport(user: string): Transport {
    return (handlers) => {
      let isOpen = true;
      const close = (code?: number, reason?: string) => {
        if (!isOpen) return;
        isOpen = false;
        server.close();
        setImmediate(() => handlers.close(code, reason));
      };
      const server = this.connect(user, {
        send: (bytes) => void setImmediate(() => isOpen && handlers.message(bytes)),
        close,
      });
      if (this.cutOff.has(user)) close(this.cutOff.get(user));
      return {
        send: (bytes) => void setImmediate(() => isOpen && server.receive(bytes)),
        close: () => close(),
      };
    };
  }

  // Serves it over WebSockets: `<url>/?user=<id>`. A first message that is text is a token, and any
  // will do.
  serve(port = 0) {
    type Data = { user: string; peer?: ReturnType<TestRelay["connect"]> };
    const server = Bun.serve<Data>({
      port,
      hostname: "127.0.0.1",
      fetch: (request, bun) => {
        const user = new URL(request.url).searchParams.get("user") ?? "";
        const isCut = this.cutOff.has(user) && this.cutOff.get(user) === undefined;
        if (isCut) return new Response("cut off", { status: 503 });
        if (bun.upgrade(request, { data: { user } })) return undefined;
        return new Response("a relay for tests", { status: 426 });
      },
      websocket: {
        maxPayloadLength: MAX_MESSAGE_BYTES,
        open: (ws) => {
          if (this.cutOff.has(ws.data.user)) return ws.close(this.cutOff.get(ws.data.user));
          ws.data.peer = this.connect(ws.data.user, {
            send: (bytes) => void ws.sendBinary(bytes),
            close: (code, reason) => ws.close(code, reason),
          });
        },
        message: (ws, message) => {
          if (typeof message !== "string") ws.data.peer?.receive(new Uint8Array(message));
        },
        close: (ws) => ws.data.peer?.close(),
      },
    });
    return { url: `ws://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
  }
}
