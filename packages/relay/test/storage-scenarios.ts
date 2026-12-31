import * as Y from "yjs";

import { SyncClient } from "../src/client.ts";
import type { LogRecord } from "../src/log.ts";
import { fileTextOf, fromFile } from "../src/page.ts";
import { wrap } from "../src/seal.ts";
import type { StoredChange, SyncStorage } from "../src/storage.ts";

// What every `SyncStorage` has to do. No test runner in here: they also run in a browser's page, where
// IndexedDB is.
export type Scenario = {
  name: string;
  // `connect` opens the same data anew, as another tab or a later run does.
  run(connect: () => SyncStorage): Promise<void>;
};

const PAGE = "page-1";

function same(actual: unknown, expected: unknown, what: string) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${what}: ${a}, not ${b}`);
}

const change = (own: Partial<StoredChange>): StoredChange => ({
  history: "h1",
  restarts: false,
  seen: 0,
  partly: null,
  gone: [],
  drop: [],
  add: [],
  sent: [],
  items: [],
  records: [],
  levels: [],
  kept: [],
  ...own,
});

const row = (id: string, text: string, unsent = false) => {
  const ydoc = new Y.Doc();
  fromFile(ydoc, "A", `${text}\n`);
  return { id, doc: PAGE, update: wrap(Y.encodeStateAsUpdate(ydoc)), unsent, group: null };
};

const record = (seq: number): { doc: string; record: LogRecord } => ({
  doc: `threads:${PAGE}`,
  record: {
    op: "create",
    id: `c${seq}`,
    target: "t",
    payload: new Uint8Array([seq]),
    seq,
    author: "ada",
    level: "edit",
    time: seq,
  },
});

const idsOf = async (storage: SyncStorage) => {
  const { updates } = await storage.load();
  return updates.map((u) => `${u.id}${u.unsent ? " unsent" : ""}`).sort();
};
const seqsOf = async (storage: SyncStorage) => {
  const { records } = await storage.load();
  return records.map((r) => r.record.seq).sort((a, b) => a - b);
};

export const storageScenarios: Scenario[] = [
  {
    name: "what was saved comes back",
    async run(connect) {
      const draft = { op: "create", id: "d", target: "t", payload: new Uint8Array([9]) } as const;
      const item = { id: "i1", doc: `threads:${PAGE}`, group: "g", kind: "record", draft } as const;
      const levels = [{ page: PAGE, level: "view" as const }];
      const kept = [{ key: "a", value: "1" }];
      const add = [row("u1", "One."), row("u2", "Two.", true)];
      const first = connect();
      await first.save(change({ restarts: true, seen: 7, records: [record(3)], add }));
      await first.save(change({ seen: 8, items: [item], levels, kept }));
      const stored = await connect().load();
      same([stored.history, stored.seen], ["h1", 8], "the number");
      same(stored.items, [item], "what waits");
      same(stored.records, [record(3)], "the records");
      same([stored.levels, stored.kept], [levels, kept], "the rest");
      same(await idsOf(connect()), ["u1", "u2 unsent"], "the updates");
      await connect().save(change({ seen: 9, drop: ["i1"], kept: [{ key: "a", value: null }] }));
      const after = await connect().load();
      same([after.items, after.kept, after.updates.length], [[], [], 2], "what was dropped");
    },
  },
  {
    name: "an update that was sent is one of the page's, and a page's are put together in the end",
    async run(connect) {
      const storage = connect();
      await storage.save(change({ restarts: true, seen: 1, add: [row("u1", "One.", true)] }));
      await storage.save(change({ seen: 2, sent: ["u1"], add: [row("u2", "Two.")] }));
      await connect().load();
      const client = await SyncClient.open(connect());
      same(client.unsent(PAGE), 0, "what waits");
      const text = fileTextOf(client, PAGE);
      same([text.includes("One."), text.includes("Two.")], [true, true], text);
    },
  },
  {
    name: "a tab that is behind does not forget what a newer one stored",
    async run(connect) {
      const [newer, behind] = [connect(), connect()];
      const records = [record(5)];
      await newer.save(change({ restarts: true, seen: 5, add: [row("u1", "One.")], records }));
      await behind.save(change({ seen: 3, gone: [PAGE, `threads:${PAGE}`] }));
      same(await idsOf(connect()), ["u1"], "the page");
      same(await seqsOf(connect()), [5], "its comments");
    },
  },
  {
    name: "a page that is forgotten or replaced takes nothing with it that another tab has still to send",
    async run(connect) {
      const [one, other] = [connect(), connect()];
      const add = [row("u1", "One."), row("mine", "Mine.", true)];
      await one.save(change({ restarts: true, seen: 5, add }));
      await other.save(change({ seen: 4, add: [row("theirs", "Theirs.", true)] }));
      // Its own was taken by the relay since, and is in what comes in its place.
      const next = change({ seen: 6, gone: [PAGE], sent: ["mine"], add: [row("u2", "Whole.")] });
      await one.save(next);
      same(await idsOf(connect()), ["theirs unsent", "u2"], "the page");
      await other.save(change({ seen: 7, sent: ["theirs"] }));
      await one.save(change({ seen: 7, gone: [PAGE] }));
      same(await idsOf(connect()), [], "the page once all is sent");
    },
  },
  {
    name: "a relay that lost its log: the lower number counts from one write on, with the records it knows",
    async run(connect) {
      const [one, stale] = [connect(), connect()];
      const records = [record(2), record(5)];
      await one.save(change({ restarts: true, seen: 5, add: [row("u1", "One.")], records }));
      await stale.save(change({ seen: 6, records: [record(6)] }));
      const next = { history: "h2", seen: 3, records: [record(2)] };
      await one.save(change({ ...next, restarts: true }));
      const stored = await connect().load();
      same([stored.history, stored.seen], ["h2", 3], "the number");
      same(await seqsOf(connect()), [2], "the records");
      same(await idsOf(connect()), ["u1"], "the page");
      // The other tab has not heard of it yet. What it writes are numbers of before.
      await stale.save(change({ seen: 9, gone: [PAGE], add: [row("u3", "Late.")], records }));
      const later = await connect().load();
      same([later.history, later.seen], ["h2", 3], "the number after the other tab wrote");
      same(await seqsOf(connect()), [2], "the records after the other tab wrote");
      same(later.updates.length > 0, true, "the page after the other tab wrote");
      same(
        later.kept.map((k) => k.key),
        ["relay:resend"],
        "that the relay may lack what it wrote",
      );
      // And when it hears, it takes nothing from the one that knew.
      await one.save(change({ history: "h2", seen: 8, records: [record(8)] }));
      await stale.save(change({ ...next, restarts: true }));
      same((await connect().load()).seen, 8, "the number in the end");
      same(await seqsOf(connect()), [2, 8], "the records in the end");
    },
  },
  {
    name: "a first copy that is still coming: how far it is, until the number moves on",
    async run(connect) {
      const at = (upTo: string, head = 9) => ({ upTo, head });
      const at_ = async () => {
        const { seen, partly } = await connect().load();
        return [seen, partly];
      };
      const [one, other] = [connect(), connect()];
      await one.save(change({ restarts: true, partly: at("b"), add: [row("u1", "One.")] }));
      same(await at_(), [0, at("b")], "the first part");
      await other.save(change({ partly: at("a") }));
      await other.save(change({}));
      same(await at_(), [0, at("b")], "with a tab that is behind");
      await one.save(change({ partly: at("c") }));
      same(await at_(), [0, at("c")], "the next part");
      await one.save(change({ seen: 9 }));
      same(await at_(), [9, null], "all of it");
    },
  },
  {
    name: "an update that cannot be read does not stop the others from loading",
    async run(connect) {
      const bad = { ...row("bad", ""), update: new Uint8Array([3, 0xff]) };
      const other = { ...row("u2", "Other."), doc: "page-2" };
      const add = [row("u1", "One."), bad, other];
      await connect().save(change({ restarts: true, seen: 3, add }));
      const client = await SyncClient.open(connect());
      same(fileTextOf(client, "page-2"), "Other.\n", "the other page");
      same(fileTextOf(client, PAGE), "One.\n", "what can be read of this one");
      same(client.isUnreadable(PAGE), true, "that it is not all");
    },
  },
];
