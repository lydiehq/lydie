import type { Level } from "./kinds.ts";
import type { LogDraft, LogRecord } from "./log.ts";
import { joinParts, mergeUpdates } from "./parts.ts";
import type { PageLevel, Partly } from "./protocol.ts";
import { wrap } from "./seal.ts";

export type StoredUpdate = {
  id: string;
  doc: string;
  // One of the document's parts (`parts.ts`), as it came from the relay or with a tag in front.
  update: Uint8Array;
  // A change made here that the relay has not taken.
  unsent: boolean;
  // Unsent changes with the same group are sent all or nothing.
  group?: string | null;
};

// A log record or a raised model number that the relay has not taken.
export type StoredItem = { id: string; doc: string; group: string | null } & (
  { kind: "record"; draft: LogDraft } | { kind: "model"; model: number }
);

export type StoredRecord = { doc: string; record: LogRecord };

// What someone beside the client keeps with it (`SyncClient.keep`). null: forget it.
export type Kept = { key: string; value: string | null };

export type StoredChange = {
  // The relay's history that `seen` and the records' numbers belong to.
  history: string;
  // The device goes on in another history than before: `seen` counts although it may be lower, and
  // `records` has all of them, whatever the storage holds of an earlier history.
  restarts: boolean;
  seen: number;
  // Of some documents the device has more than `seen` says, while the first of it is still coming.
  partly: Partly | null;
  // Documents to forget, before anything is added: but for updates that are not sent yet and not in
  // `sent`. Those of this client are in `drop`; the rest are another's, which nobody was told are lost.
  gone: string[];
  // Ids of unsent updates and items to forget, also before anything is added.
  drop: string[];
  add: StoredUpdate[];
  // Ids of stored updates the relay has now taken.
  sent: string[];
  // Items that wait to be sent.
  items: StoredItem[];
  // Records of logs, each in place of what is stored under its document and `seq`.
  records: StoredRecord[];
  // What this device may do with these pages.
  levels: PageLevel[];
  kept: Kept[];
};

// Ids of unsent updates and items sort in the order they were made.
export type Stored = {
  history: string;
  seen: number;
  partly: Partly | null;
  updates: StoredUpdate[];
  items: StoredItem[];
  records: StoredRecord[];
  levels: PageLevel[];
  kept: Kept[];
};

// Set by a storage when a client wrote numbers of a history that is over: the relay may lack what
// came with them.
export const RESEND = "relay:resend";

// Where a device keeps its documents between runs. `save` stores all of a change or nothing: `seen`
// may never be ahead of the updates. Several clients (tabs) may share one, each with what it has to
// send, so a change only adds: the highest `seen` of the current history stays, `gone` from behind it
// forgets nothing, and of a client in an earlier history only the updates count, since every
// other number in its change means something else now.
export type SyncStorage = {
  load(): Promise<Stored>;
  save(change: StoredChange): Promise<void>;
};

// Which of two places in one history is further. Between two in the same `sync` neither is wrong.
export function further<T extends Pick<Stored, "seen" | "partly">>(a: T, b: T): T {
  if (a.seen !== b.seen) return a.seen > b.seen ? a : b;
  const [x, y] = [a.partly, b.partly];
  if (!x || !y) return x ? a : b;
  if (x.head !== y.head) return x.head > y.head ? a : b;
  return x.upTo > y.upTo ? a : b;
}

export function memoryStorage(): SyncStorage {
  let history = "";
  let at: Pick<Stored, "seen" | "partly"> = { seen: 0, partly: null };
  const updates = new Map<string, StoredUpdate>();
  const items = new Map<string, StoredItem>();
  const records = new Map<string, StoredRecord>();
  const levels = new Map<string, Level>();
  const kept = new Map<string, string>();
  return {
    async load() {
      return {
        history,
        ...at,
        updates: [...updates.values()],
        items: [...items.values()],
        records: [...records.values()],
        levels: [...levels].map(([page, level]) => ({ page, level })),
        kept: [...kept].map(([key, value]) => ({ key, value })),
      };
    },
    async save(change) {
      if (change.restarts && change.history !== history) {
        history = change.history;
        at = { seen: 0, partly: null };
        records.clear();
      }
      const isCurrent = change.history === history;
      if (isCurrent && change.seen >= at.seen) {
        const [gone, sent] = [new Set(change.gone), new Set(change.sent)];
        for (const [id, { doc, unsent }] of updates) {
          if (gone.has(doc) && (!unsent || sent.has(id))) updates.delete(id);
        }
        for (const [key, { doc }] of records) if (gone.has(doc)) records.delete(key);
      }
      for (const id of change.drop) {
        updates.delete(id);
        items.delete(id);
      }
      for (const row of change.add) updates.set(row.id, row);
      for (const id of change.sent) {
        const row = updates.get(id);
        if (row) updates.set(id, { ...row, unsent: false });
      }
      for (const item of change.items) items.set(item.id, item);
      for (const { page, level } of change.levels) levels.set(page, level);
      for (const { key, value } of change.kept) {
        if (value === null) kept.delete(key);
        else kept.set(key, value);
      }
      if (!isCurrent) return void kept.set(RESEND, "1");
      for (const row of change.records) records.set(`${row.doc}\n${row.record.seq}`, row);
      at = further(at, { seen: change.seen, partly: change.partly });
    },
  };
}

let made = 0;
// Sorts after every id made before it.
export function rowId(): string {
  const time = Date.now().toString(36).padStart(9, "0");
  const count = (made++).toString(36).padStart(7, "0");
  return `${time}-${count}-${Math.random().toString(36).slice(2, 10)}`;
}

// A stored update of one or more changes made here.
type Row = { id: string; edits: Edit[] };

// A change to a document made here. `lost`: the relay will not have it.
export type Edit = {
  id: string;
  readonly update: Uint8Array;
  // The same as `squeeze` makes it, when it is there already.
  packed?: Uint8Array | undefined;
  group: string | null;
  state: "waiting" | "taken" | "lost";
  row: Row | null;
};

type Unsaved = { edits: Edit[]; received: Uint8Array[] };

const SAVE_MS = 200;
// A storage that failed this often in a row will not take the next one either.
const FAILING_AFTER = 3;
export const RETRY_MS = 1_000;

// Gathers what changes in a client and stores it, at most every SAVE_MS.
export class Saver {
  private docs = new Map<string, Unsaved>();
  private items = new Map<string, StoredItem>();
  private records = new Map<string, StoredRecord>();
  private levels = new Map<string, Level>();
  private kept = new Map<string, string | null>();
  private sentRows: string[] = [];
  private dropped = new Set<string>();
  private goneDocs = new Set<string>();
  private restarts = false;
  private isDirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // Changes taken from the client and not stored yet, in order.
  private queue: StoredChange[] = [];
  private writing: Promise<void> | null = null;
  private failures = 0;

  constructor(
    private readonly storage: SyncStorage,
    private readonly at: () => Pick<Stored, "history" | "seen" | "partly">,
    // `isFailing` is another than it was.
    private readonly onFailing: () => void,
  ) {}

  get isFailing(): boolean {
    return this.failures >= FAILING_AFTER;
  }

  private unsaved(doc: string): Unsaved {
    let unsaved = this.docs.get(doc);
    if (!unsaved) this.docs.set(doc, (unsaved = { edits: [], received: [] }));
    return unsaved;
  }

  edited(doc: string, edit: Edit) {
    this.unsaved(doc).edits.push(edit);
    this.moved();
  }

  received(doc: string, parts: readonly Uint8Array[]) {
    const { received } = this.unsaved(doc);
    for (const part of parts) received.push(part);
    this.moved();
  }

  // The relay took these changes, or they are lost. A row can hold some of both: then what was taken
  // of it is stored anew, or the document would miss an update the relay thinks it has.
  settled(doc: string, edits: Edit[], state: "taken" | "lost") {
    const rows = new Set<Row>();
    for (const edit of edits) {
      edit.state = state;
      if (edit.row) rows.add(edit.row);
    }
    for (const row of rows) {
      if (row.edits.some((e) => e.state === "waiting")) continue;
      const taken = row.edits.filter((e) => e.state === "taken").map((e) => e.update);
      if (taken.length === row.edits.length) {
        this.sentRows.push(row.id);
      } else {
        this.dropped.add(row.id);
        if (taken.length) this.received(doc, taken.map(wrap));
      }
    }
    this.moved();
  }

  queued(item: StoredItem) {
    this.items.set(item.id, item);
    this.moved();
  }

  // The relay took the item, or it is lost.
  unqueued(item: StoredItem) {
    if (!this.items.delete(item.id)) this.dropped.add(item.id);
    this.moved();
  }

  recorded(doc: string, record: LogRecord) {
    this.records.set(`${doc}\n${record.seq}`, { doc, record });
    this.moved();
  }

  leveled({ page, level }: PageLevel) {
    this.levels.set(page, level);
    this.moved();
  }

  keep({ key, value }: Kept) {
    this.kept.set(key, value);
    this.moved();
  }

  // The relay goes on in another history, of which the device has these records.
  restarted(records: Iterable<StoredRecord>) {
    this.restarts = true;
    this.records.clear();
    for (const { doc, record } of records) this.recorded(doc, record);
    this.moved();
  }

  gone(doc: string) {
    this.docs.delete(doc);
    for (const [key, row] of this.records) if (row.doc === doc) this.records.delete(key);
    this.goneDocs.add(doc);
    this.moved();
  }

  // The relay's copy in place of what is stored, with the changes made here that still wait.
  replaced(doc: string, parts: readonly Uint8Array[], waiting: Edit[]) {
    this.gone(doc);
    if (parts.length) this.received(doc, parts);
    for (const edit of waiting) {
      if (edit.row) this.dropped.add(edit.row.id);
      edit.row = null;
      this.edited(doc, edit);
    }
  }

  moved() {
    this.isDirty = true;
    this.timer ??= setTimeout(() => void this.flush().catch(() => {}), SAVE_MS);
  }

  private take(): StoredChange {
    const add: StoredUpdate[] = [];
    for (const [doc, { edits, received }] of this.docs) {
      const known = [...received];
      const rows: Row[] = [];
      for (const edit of edits) {
        if (edit.state === "taken") known.push(wrap(edit.update));
        if (edit.state !== "waiting") continue;
        let row = rows.at(-1);
        // Only neighbours share a row, so that the order survives.
        if (!row || row.edits[0]!.group !== edit.group) {
          rows.push((row = { id: edit.id, edits: [] }));
        }
        row.edits.push(edit);
        edit.row = row;
      }
      const joined = known.length ? joinParts(known) : null;
      for (const update of joined ? [joined] : known) {
        add.push({ id: rowId(), doc, update, unsent: false });
      }
      for (const row of rows) {
        const { group } = row.edits[0]!;
        const update = wrap(mergeUpdates(row.edits.map((e) => e.update)));
        add.push({ id: row.id, doc, update, unsent: true, group });
      }
    }
    const change: StoredChange = {
      ...this.at(),
      restarts: this.restarts,
      gone: [...this.goneDocs],
      drop: [...this.dropped],
      add,
      sent: this.sentRows,
      items: [...this.items.values()],
      records: [...this.records.values()].map(({ doc, record }) => ({
        doc,
        record: { ...record },
      })),
      levels: [...this.levels].map(([page, level]) => ({ page, level })),
      kept: [...this.kept].map(([key, value]) => ({ key, value })),
    };
    this.docs = new Map();
    this.items = new Map();
    this.records = new Map();
    this.levels = new Map();
    this.kept = new Map();
    this.sentRows = [];
    this.dropped = new Set();
    this.goneDocs = new Set();
    this.restarts = false;
    this.isDirty = false;
    return change;
  }

  // The first write starts before this returns, for a page that is about to go.
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.isDirty) this.queue.push(this.take());
    this.writing ??= this.write().finally(() => (this.writing = null));
    return this.writing;
  }

  private async write() {
    while (this.queue.length) {
      try {
        await this.storage.save(this.queue[0]!);
      } catch (error) {
        if (++this.failures === FAILING_AFTER) this.onFailing();
        // It stays in front: what comes after builds on it.
        this.timer ??= setTimeout(() => void this.flush().catch(() => {}), RETRY_MS);
        throw error;
      }
      this.queue.shift();
      const wasFailing = this.isFailing;
      this.failures = 0;
      if (wasFailing) this.onFailing();
    }
  }
}
