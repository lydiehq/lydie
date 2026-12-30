import * as Y from "yjs";

import type { Edit } from "./client.ts";

export type StoredUpdate = {
  id: string;
  doc: string;
  update: Uint8Array;
  // A change made here that the relay has not taken.
  unsent: boolean;
  // What came beside a snapshot; it describes the doc only while this is its one update.
  note?: Uint8Array | null;
};

export type StoredChange = {
  seen: number;
  // Documents to forget, before `add`.
  gone: string[];
  add: StoredUpdate[];
  // Ids of stored updates the relay has now taken.
  sent: string[];
};

// Where a device keeps its documents between runs. `save` stores all of a change or nothing: `seen`
// may never be ahead of the updates. Several clients (tabs) may share one, so a change only adds:
// the highest `seen` stays, and a change from behind it forgets nothing.
export type SyncStorage = {
  load(): Promise<{ seen: number; updates: StoredUpdate[] }>;
  save(change: StoredChange): Promise<void>;
};

export function memoryStorage(): SyncStorage {
  let seen = 0;
  const rows = new Map<string, StoredUpdate>();
  return {
    async load() {
      return { seen, updates: [...rows.values()] };
    },
    async save(change) {
      if (change.seen >= seen) {
        for (const { id, doc } of [...rows.values()])
          if (change.gone.includes(doc)) rows.delete(id);
      }
      for (const row of change.add) rows.set(row.id, row);
      for (const id of change.sent) {
        const row = rows.get(id);
        if (row) rows.set(id, { ...row, unsent: false });
      }
      seen = Math.max(seen, change.seen);
    },
  };
}

// A stored update, and how many of the changes in it the relay has not taken.
export type StoredRow = { id: string; left: number };

type Unsaved = { edits: Edit[]; received: Uint8Array[]; note: Uint8Array | null };

const SAVE_MS = 200;
const RETRY_MS = 1_000;

const merge = (updates: Uint8Array[]) =>
  updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);

// Gathers what changes in a client and stores it, at most every SAVE_MS.
export class Saver {
  private docs = new Map<string, Unsaved>();
  private sentRows: string[] = [];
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

  sent(edits: Edit[]) {
    for (const edit of edits) {
      edit.sent = true;
      if (edit.row && --edit.row.left === 0) this.sentRows.push(edit.row.id);
    }
    this.moved();
  }

  gone(doc: string) {
    this.docs.delete(doc);
    this.goneDocs.add(doc);
    this.moved();
  }

  moved() {
    this.isDirty = true;
    this.timer ??= setTimeout(() => void this.flush().catch(() => {}), SAVE_MS);
  }

  private take(): StoredChange {
    const add: StoredUpdate[] = [];
    for (const [doc, { edits, received, note }] of this.docs) {
      const mine = edits.filter(({ sent }) => !sent);
      const known = [...received, ...edits.filter(({ sent }) => sent).map((e) => e.update)];
      if (known.length) {
        add.push({ id: crypto.randomUUID(), doc, update: merge(known), unsent: false, note });
      }
      if (!mine.length) continue;
      const row: StoredRow = { id: crypto.randomUUID(), left: mine.length };
      for (const edit of mine) edit.row = row;
      add.push({ id: row.id, doc, update: merge(mine.map((e) => e.update)), unsent: true });
    }
    const change = { seen: this.seen(), gone: [...this.goneDocs], add, sent: this.sentRows };
    this.docs = new Map();
    this.sentRows = [];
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
