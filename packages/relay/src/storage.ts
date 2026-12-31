import * as Y from "yjs";

import type { Level } from "./kinds.ts";
import type { LogDraft, LogRecord } from "./log.ts";
import type { PageLevel } from "./protocol.ts";

export type StoredUpdate = {
  id: string;
  doc: string;
  update: Uint8Array;
  // A change made here that the relay has not taken.
  unsent: boolean;
  // Unsent changes with the same group are sent all or nothing.
  group?: string | null;
  // What came beside a snapshot; it describes the doc only while this is its one update.
  note?: Uint8Array | null;
};

// A log record or a raised model number that the relay has not taken.
export type StoredItem = { id: string; doc: string; group: string | null } & (
  { kind: "record"; draft: LogDraft } | { kind: "model"; model: number }
);

export type StoredRecord = { doc: string; record: LogRecord };

// What someone beside the client keeps with it (`SyncClient.keep`). null: forget it.
export type Kept = { key: string; value: string | null };

export type StoredChange = {
  seen: number;
  // Documents to forget, before anything is added.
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
  seen: number;
  updates: StoredUpdate[];
  items: StoredItem[];
  records: StoredRecord[];
  levels: PageLevel[];
  kept: Kept[];
};

// Where a device keeps its documents between runs. `save` stores all of a change or nothing: `seen`
// may never be ahead of the updates. Several clients (tabs) may share one, so a change only adds:
// the highest `seen` stays, and `gone` from behind it forgets nothing.
export type SyncStorage = {
  load(): Promise<Stored>;
  save(change: StoredChange): Promise<void>;
};

export function memoryStorage(): SyncStorage {
  let seen = 0;
  const updates = new Map<string, StoredUpdate>();
  const items = new Map<string, StoredItem>();
  const records = new Map<string, StoredRecord>();
  const levels = new Map<string, Level>();
  const kept = new Map<string, string>();
  return {
    async load() {
      return {
        seen,
        updates: [...updates.values()],
        items: [...items.values()],
        records: [...records.values()],
        levels: [...levels].map(([page, level]) => ({ page, level })),
        kept: [...kept].map(([key, value]) => ({ key, value })),
      };
    },
    async save(change) {
      if (change.seen >= seen) {
        const gone = new Set(change.gone);
        for (const [id, { doc }] of updates) if (gone.has(doc)) updates.delete(id);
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
      for (const row of change.records) records.set(`${row.doc}\n${row.record.seq}`, row);
      for (const { page, level } of change.levels) levels.set(page, level);
      for (const { key, value } of change.kept) {
        if (value === null) kept.delete(key);
        else kept.set(key, value);
      }
      seen = Math.max(seen, change.seen);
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
  update: Uint8Array;
  group: string | null;
  state: "waiting" | "taken" | "lost";
  row: Row | null;
};

type Unsaved = { edits: Edit[]; received: Uint8Array[]; note: Uint8Array | null };

const SAVE_MS = 200;
export const RETRY_MS = 1_000;

const merge = (updates: Uint8Array[]) =>
  updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);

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
  private isDirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // Changes taken from the client and not stored yet, in order.
  private queue: StoredChange[] = [];
  private writing: Promise<void> | null = null;

  constructor(
    private readonly storage: SyncStorage,
    private readonly seen: () => number,
  ) {}

  private unsaved(doc: string): Unsaved {
    let unsaved = this.docs.get(doc);
    if (!unsaved) this.docs.set(doc, (unsaved = { edits: [], received: [], note: null }));
    return unsaved;
  }

  edited(doc: string, edit: Edit) {
    this.unsaved(doc).edits.push(edit);
    this.moved();
  }

  received(doc: string, updates: Uint8Array[], note: Uint8Array | null) {
    const unsaved = this.unsaved(doc);
    unsaved.note = note;
    unsaved.received.push(...updates);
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
        if (taken.length) this.received(doc, taken, null);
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

  gone(doc: string) {
    this.docs.delete(doc);
    for (const [key, row] of this.records) if (row.doc === doc) this.records.delete(key);
    this.goneDocs.add(doc);
    this.moved();
  }

  // The relay's copy in place of what is stored, with the changes made here that still wait.
  replaced(doc: string, updates: Uint8Array[], note: Uint8Array | null, waiting: Edit[]) {
    this.gone(doc);
    if (updates.length) this.received(doc, updates, note);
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
    for (const [doc, { edits, received, note }] of this.docs) {
      const known = [...received];
      const rows: Row[] = [];
      for (const edit of edits) {
        if (edit.state === "taken") known.push(edit.update);
        if (edit.state !== "waiting") continue;
        let row = rows.at(-1);
        // Only neighbours share a row, so that the order survives.
        if (!row || row.edits[0]!.group !== edit.group) {
          rows.push((row = { id: edit.id, edits: [] }));
        }
        row.edits.push(edit);
        edit.row = row;
      }
      if (known.length) {
        const beside = known.length === 1 ? note : null;
        add.push({ id: rowId(), doc, update: merge(known), unsent: false, note: beside });
      }
      for (const row of rows) {
        const { group } = row.edits[0]!;
        const update = merge(row.edits.map((e) => e.update));
        add.push({ id: row.id, doc, update, unsent: true, group });
      }
    }
    const change: StoredChange = {
      seen: this.seen(),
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
        // It stays in front: what comes after builds on it.
        this.timer ??= setTimeout(() => void this.flush().catch(() => {}), RETRY_MS);
        throw error;
      }
      this.queue.shift();
    }
  }
}
