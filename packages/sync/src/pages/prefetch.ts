// Fetches the text of hosted pages before they are opened. Sync brings only a page's title and
// properties; its text comes the first time the page is opened on a phone, unless it was fetched here.
// Free of React Native.
import type { Collab, CollabDocument } from "../collab/collab.ts";

// How long a page stays open after a finger was put on its row, and after it was fetched.
const PRESSED_MS = 10_000;
const FETCHED_MS = 2_000;

export type PrefetchLimits = {
  // Pages and bytes while the workspace is open, whoever asked for them.
  pages: number;
  bytes: number;
  concurrency: number;
  // A page may take this long before the next one's turn.
  waitMs: number;
};

const LIMITS: PrefetchLimits = {
  pages: 200,
  bytes: 10_000_000,
  concurrency: 2,
  waitMs: 8_000,
};

export type Prefetch = {
  // Fetches the text of those that have none on this phone, before any asked for earlier.
  add(documentIds: readonly string[]): void;
  // This page is about to be opened: reads its copy, or fetches it past the queue and the limits.
  prepare(documentId: string): void;
  // The page someone waited for may have come.
  next(): void;
  pause(): void;
  resume(): void;
  close(): void;
};

export function createPrefetch(options: {
  collab: Pick<Collab, "open" | "status">;
  // The pages that have a copy here.
  stored: () => Promise<string[]>;
  // Someone waits for a page they opened: that one has the connection and this thread to itself.
  isBusy: () => boolean;
  limits?: Partial<PrefetchLimits>;
}): Prefetch {
  const { collab } = options;
  const limits = { ...LIMITS, ...options.limits };
  let queue: string[] = [];
  // Here already, or tried.
  const known = new Set<string>();
  const held = new Map<
    string,
    { doc: CollabDocument; until: number; timer: ReturnType<typeof setTimeout> }
  >();
  let reading: Promise<void> | null = null;
  let running = 0;
  let pages = 0;
  let bytes = 0;
  let paused = false;
  let closed = false;

  function open(documentId: string) {
    const doc = collab.open(documentId);
    // Nobody is on the page yet, and the others must not see this person there.
    doc.awareness.setLocalState(null);
    return doc;
  }

  // Keeps the page open for this long from now, or for as long as it was to be kept already.
  function hold(documentId: string, ms: number) {
    const before = held.get(documentId);
    const until = Math.max(before?.until ?? 0, Date.now() + ms);
    if (before) clearTimeout(before.timer);
    const doc = before?.doc ?? open(documentId);
    const timer = setTimeout(() => {
      held.delete(documentId);
      doc.release();
    }, until - Date.now());
    held.set(documentId, { doc, until, timer });
  }

  async function fetch(documentId: string) {
    const doc = open(documentId);
    const count = (update: Uint8Array) => {
      bytes += update.length;
    };
    doc.ydoc.on("update", count);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limits.waitMs);
    });
    await Promise.race([doc.body, late]);
    clearTimeout(timer);
    doc.ydoc.off("update", count);
    // It may have been the connection.
    if (!doc.hasBody()) known.delete(documentId);
    else if (!closed) hold(documentId, FETCHED_MS);
    doc.release();
  }

  const isCut = () => {
    const { connection } = collab.status.get();
    return connection === "offline" || connection === "auth-expired";
  };

  function pump() {
    while (
      queue.length > 0 &&
      running < limits.concurrency &&
      pages < limits.pages &&
      bytes < limits.bytes &&
      !paused &&
      !closed &&
      !reading &&
      !isCut() &&
      !options.isBusy()
    ) {
      const next = queue.shift()!;
      if (known.has(next)) continue;
      known.add(next);
      running++;
      pages++;
      fetch(next)
        .catch(() => {})
        .finally(() => {
          running--;
          pump();
        });
    }
  }

  // The pool says when there is a connection again.
  const off = collab.status.subscribe(pump);

  return {
    add(documentIds) {
      if (closed) return;
      const wanted = new Set(documentIds.filter((id) => !known.has(id)));
      if (wanted.size === 0) return;
      queue = [...wanted, ...queue.filter((id) => !wanted.has(id))].slice(0, limits.pages);
      reading ??= options
        .stored()
        .then(
          (ids) => ids.forEach((id) => known.add(id)),
          () => {},
        )
        .finally(() => {
          reading = null;
          pump();
        });
    },
    prepare(documentId) {
      if (!closed) hold(documentId, PRESSED_MS);
    },
    next: pump,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      pump();
    },
    close() {
      closed = true;
      off();
      queue = [];
      for (const { doc, timer } of held.values()) {
        clearTimeout(timer);
        doc.release();
      }
      held.clear();
    },
  };
}
