import { decodeClient, encode } from "../src/protocol.ts";
import type { ClientMessage, Item, RelayMessage } from "../src/protocol.ts";
import type { Link, Transport } from "../src/transport.ts";

type Entry = Item & { seq: number };
type Peer = { user: string; link: Link; told: number; isGreeted: boolean; asked: Set<string> };

// A relay for tests: one workspace in memory, where everyone may write unless told otherwise. It
// speaks the protocol and nothing more: nothing is stored, and who connects is taken at their word.
export class TestRelay {
  head = 0;
  private log: Entry[] = [];
  private peers = new Set<Peer>();
  private levels = new Map<string, { level: "read" | "none"; since: number }>();
  private cutOff = new Set<string>();

  constructor(private readonly compactAfter = 32) {}

  // From now on the relay refuses this user's changes to the document. It does not tell them.
  setReadOnly(user: string, doc: string) {
    this.levels.set(`${user}\n${doc}`, { level: "read", since: 0 });
  }

  setWritable(user: string, doc: string) {
    this.levels.delete(`${user}\n${doc}`);
  }

  revoke(user: string, doc: string) {
    this.levels.set(`${user}\n${doc}`, { level: "none", since: ++this.head });
    for (const peer of this.peers) if (peer.user === user) this.update(peer, [], [doc]);
  }

  // Drops a user's connections and takes no new ones until `restore`.
  cut(user: string) {
    this.cutOff.add(user);
    for (const peer of [...this.peers]) if (peer.user === user) peer.link.close();
  }

  restore(user: string) {
    this.cutOff.delete(user);
  }

  private can(user: string, doc: string) {
    return this.levels.get(`${user}\n${doc}`) ?? { level: "write", since: 0 };
  }

  private send(peer: Peer, message: RelayMessage) {
    peer.link.send(encode(message));
  }

  private update(peer: Peer, items: Item[], gone: string[] = []) {
    if (!peer.isGreeted) return;
    this.send(peer, { type: "updates", from: peer.told, head: this.head, items, gone });
    peer.told = this.head;
  }

  connect(user: string, link: Link) {
    const peer: Peer = { user, link, told: 0, isGreeted: false, asked: new Set() };
    this.peers.add(peer);
    return {
      receive: (bytes: Uint8Array) => {
        if (this.peers.has(peer)) this.handle(peer, decodeClient(bytes));
      },
      close: () => void this.peers.delete(peer),
    };
  }

  private handle(peer: Peer, m: ClientMessage) {
    const { user } = peer;
    const others = [...this.peers].filter((other) => other !== peer && other.isGreeted);
    const reads = (reader: Peer, doc: string) => this.can(reader.user, doc).level !== "none";
    switch (m.type) {
      case "hello": {
        const items = this.log.filter(({ seq, doc }) => seq > m.since && reads(peer, doc));
        const gone = [...this.levels].flatMap(([key, { level, since }]) =>
          level === "none" && since > m.since && key.startsWith(`${user}\n`)
            ? [key.slice(user.length + 1)]
            : [],
        );
        peer.isGreeted = true;
        peer.told = this.head;
        return this.send(peer, { type: "sync", head: this.head, items, gone });
      }
      case "presence":
        if (!reads(peer, m.doc) || !this.log.some(({ doc }) => doc === m.doc)) return;
        for (const other of others) {
          if (reads(other, m.doc)) this.send(other, { ...m, author: user });
        }
        return;
      case "push": {
        const isTaken = ({ doc }: { doc: string }) => this.can(user, doc).level === "write";
        const items = m.items.filter(isTaken).map(({ doc, update }) => {
          const entry = { doc, author: user, update: update.slice(), seq: ++this.head };
          this.log.push(entry);
          return entry;
        });
        const refused = m.items.filter((item) => !isTaken(item)).map(({ doc }) => doc);
        this.send(peer, { type: "ack", ref: m.ref, from: peer.told, head: this.head, refused });
        peer.told = this.head;
        for (const other of others) {
          const visible = items.filter(({ doc }) => reads(other, doc));
          if (visible.length) this.update(other, visible);
        }
        const due = [...new Set(items.map(({ doc }) => doc))].filter(
          (doc) =>
            !peer.asked.has(doc) &&
            this.log.filter((entry) => entry.doc === doc).length > this.compactAfter,
        );
        for (const doc of due) peer.asked.add(doc);
        if (due.length) this.send(peer, { type: "compact", docs: due });
        return;
      }
      case "snapshot": {
        peer.asked.delete(m.doc);
        if (this.can(user, m.doc).level !== "write" || m.covers > this.head) return;
        const kept = this.log.filter(({ doc, seq }) => doc !== m.doc || seq > m.covers);
        const snapshot = { doc: m.doc, author: user, update: m.state.slice(), seq: m.covers };
        this.log = [snapshot, ...kept];
        return;
      }
    }
  }

  // Connects a client in this process. Messages arrive in order, each on a later task.
  transport(user: string): Transport {
    return (handlers) => {
      let isOpen = true;
      const close = () => {
        if (!isOpen) return;
        isOpen = false;
        server.close();
        setImmediate(() => handlers.close());
      };
      const server = this.connect(user, {
        send: (bytes) => void setImmediate(() => isOpen && handlers.message(bytes)),
        close,
      });
      if (this.cutOff.has(user)) close();
      return {
        send: (bytes) => void setImmediate(() => isOpen && server.receive(bytes)),
        close,
      };
    };
  }

  // Serves it over WebSockets: `<url>/?user=<id>`.
  serve(port = 0) {
    type Data = { user: string; peer?: ReturnType<TestRelay["connect"]> };
    const server = Bun.serve<Data>({
      port,
      hostname: "127.0.0.1",
      fetch: (request, bun) => {
        const user = new URL(request.url).searchParams.get("user") ?? "";
        if (this.cutOff.has(user)) return new Response("cut off", { status: 503 });
        if (bun.upgrade(request, { data: { user } })) return undefined;
        return new Response("a relay for tests", { status: 426 });
      },
      websocket: {
        open: (ws) => {
          ws.data.peer = this.connect(ws.data.user, {
            send: (bytes) => void ws.sendBinary(bytes),
            close: () => ws.close(),
          });
        },
        message: (ws, message) => ws.data.peer?.receive(new Uint8Array(message as Buffer)),
        close: (ws) => ws.data.peer?.close(),
      },
    });
    return { url: `ws://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
  }
}
