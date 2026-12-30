import { decodeClient, encode } from "@lydie/relay";
import type { Handlers, Item, RelayMessage, Transport } from "@lydie/relay";

type Entry = { seq: number; item: Item };
type Connection = { handlers: Handlers; told: number; greeted: boolean };

// A test double of a relay: one workspace in memory, everyone may write. It numbers updates,
// passes them on and asks for snapshots, so clients meet every message the protocol has.
export class TestRelay {
  head = 0;
  private entries: Entry[] = [];
  private readonly connections = new Set<Connection>();

  constructor(private readonly compactAfter = 8) {}

  connect: Transport = (handlers) => {
    const connection: Connection = { handlers, told: 0, greeted: false };
    this.connections.add(connection);
    return {
      send: (bytes) => {
        const own = bytes.slice();
        setImmediate(() => {
          if (this.connections.has(connection)) this.receive(connection, own);
        });
      },
      close: () => this.connections.delete(connection),
    };
  };

  private send(to: Connection, message: RelayMessage) {
    const bytes = encode(message);
    setImmediate(() => {
      if (this.connections.has(to)) to.handlers.message(bytes);
    });
  }

  private receive(from: Connection, bytes: Uint8Array) {
    const m = decodeClient(bytes);
    if (m.type === "hello") {
      const items = this.entries.filter((e) => e.seq > m.since).map((e) => e.item);
      from.told = this.head;
      from.greeted = true;
      this.send(from, { type: "sync", head: this.head, items, gone: [] });
    } else if (m.type === "push") {
      const items = m.items.map(({ doc, update }) => ({ doc, author: "", update: update.slice() }));
      for (const item of items) this.entries.push({ seq: ++this.head, item });
      for (const to of this.connections) {
        if (!to.greeted) continue;
        const numbers = { from: to.told, head: this.head };
        to.told = this.head;
        if (to === from) this.send(to, { type: "ack", ref: m.ref, ...numbers, refused: [] });
        else this.send(to, { type: "updates", ...numbers, items, gone: [] });
      }
      const long = [...new Set(items.map((i) => i.doc))].filter(
        (doc) => this.entries.filter((e) => e.item.doc === doc).length > this.compactAfter,
      );
      if (long.length) this.send(from, { type: "compact", docs: long });
    } else if (m.type === "snapshot") {
      this.entries = this.entries.filter((e) => e.item.doc !== m.doc || e.seq > m.covers);
      const item = { doc: m.doc, author: "", update: m.state.slice() };
      this.entries.push({ seq: m.covers, item });
      this.entries.sort((a, b) => a.seq - b.seq);
    }
  }
}
