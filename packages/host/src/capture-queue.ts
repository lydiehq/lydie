// Empties the share extension's queue. An item leaves it only once its page is saved.
import { readItem } from "./capture-item.ts";
import type { CaptureDestination, CaptureItem } from "./capture-item.ts";
import { CaptureHeld } from "./capture-save.ts";
import type { CaptureFiles } from "./capture-save.ts";

export type QueueFiles = CaptureFiles & {
  // `json` is null for an item whose description cannot be read.
  list(): Promise<{ id: string; json: string | null }[]>;
  write(id: string, json: string): Promise<void>;
  remove(id: string): Promise<void>;
};

export type HeldItem = {
  id: string;
  // Null: not readable.
  item: CaptureItem | null;
  kind: CaptureHeld["kind"];
  reason: string;
};

export type CaptureState = { busy: boolean; held: readonly HeldItem[] };

export type CaptureReport = {
  saved: readonly CaptureItem[];
  // Held now and not the last time.
  newlyHeld: readonly HeldItem[];
};

export type CaptureQueue = {
  getSnapshot: () => CaptureState;
  subscribe: (listener: () => void) => () => void;
  drain(): Promise<void>;
  // Saves it somewhere else than was chosen in the share sheet.
  redirect(id: string, destination: CaptureDestination): Promise<void>;
  discard(id: string): Promise<void>;
};

export function createCaptureQueue(options: {
  files: QueueFiles;
  save: (item: CaptureItem) => Promise<void>;
  onReport: (report: CaptureReport) => void;
}): CaptureQueue {
  const { files, save, onReport } = options;
  let state: CaptureState = { busy: false, held: [] };
  const listeners = new Set<() => void>();
  let running: Promise<void> | null = null;
  let askedAgain = false;
  // Thrown away while a pass that read them runs.
  const discarded = new Set<string>();

  const set = (next: Partial<CaptureState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  async function pass() {
    const entries = (await files.list()).map(({ id, json }) => ({ id, item: readItem(json) }));
    // This phone's first: they do not wait for a slow network.
    const rank = ({ item }: (typeof entries)[number]) =>
      `${item?.destination.kind === "local" ? 0 : 1}${item?.createdAt ?? ""}`;
    entries.sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
    const saved: CaptureItem[] = [];
    const held: HeldItem[] = [];
    for (const { id, item } of entries) {
      if (discarded.has(id)) continue;
      if (!item) {
        const reason = "What was shared could not be read.";
        held.push({ id, item, kind: "refused", reason });
        continue;
      }
      try {
        await save(item);
        await files.remove(id);
        saved.push(item);
      } catch (error) {
        if (discarded.has(id)) continue;
        const known = error instanceof CaptureHeld;
        if (!known) console.error("Saving a shared item", error);
        const reason = error instanceof Error ? error.message : String(error);
        held.push({ id, item, kind: known ? error.kind : "refused", reason });
      }
    }
    const before = new Set(state.held.map(({ id }) => id));
    set({ held: held.filter(({ id }) => !discarded.has(id)) });
    const newlyHeld = state.held.filter(({ id }) => !before.has(id));
    if (saved.length > 0 || newlyHeld.length > 0) onReport({ saved, newlyHeld });
  }

  async function run() {
    set({ busy: true });
    try {
      do {
        askedAgain = false;
        await pass();
      } while (askedAgain);
    } finally {
      running = null;
      discarded.clear();
      set({ busy: false });
    }
  }

  const drain = () => {
    if (running) askedAgain = true;
    else running = run();
    return running!;
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    drain,
    async redirect(id, destination) {
      // A pass may be saving it where it was to go: written over now, it would be lost as that ends.
      await running?.catch(() => {});
      const item = state.held.find((each) => each.id === id)?.item;
      if (!item) return;
      await files.write(id, JSON.stringify({ ...item, destination }));
      await drain();
    },
    async discard(id) {
      if (running) discarded.add(id);
      await files.remove(id);
      set({ held: state.held.filter((each) => each.id !== id) });
    },
  };
}
