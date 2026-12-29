// Keeps the words of the hosted pages this phone has searchable without a connection: a page's text is
// indexed as its copy is stored, whether it was opened or fetched ahead.
import { cutText } from "@lydie/contract";
import type { PageTexts, Store } from "@lydie/store";
import type * as Y from "yjs";

import { plainText, wordsOf } from "./text.ts";

type YjsStore = Store["yjs"];

// Reading a page back takes tens of milliseconds, and typing stores one twice a second.
const SETTLED_MS = 4_000;
// Between two pages, for whatever else waits.
const PAUSE_MS = 150;
const MAX_CHARS = 200_000;

export type TextIndex = {
  // The pages' storage, with the index beside it: what stores and forgets a copy.
  storage: YjsStore;
  // Indexes the copies that were here before the index was.
  catchUp(): Promise<void>;
  pause(): void;
  resume(): void;
  close(): Promise<void>;
};

export function createTextIndex(options: {
  yjs: YjsStore;
  texts: PageTexts;
  // The page's document when it is open: it has all that is stored, and need not be made again.
  inMemory?: (documentId: string) => Y.Doc | null;
  // Someone waits for a page they opened.
  isBusy?: () => boolean;
  settledMs?: number;
  pauseMs?: number;
}): TextIndex {
  const { yjs, texts } = options;
  const settledMs = options.settledMs ?? SETTLED_MS;
  const pauseMs = options.pauseMs ?? PAUSE_MS;
  // Pages to read, and when each has been left alone for long enough.
  const due = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let isPaused = false;
  let isClosed = false;
  // One write at a time: a page forgotten while it is read must be gone in the end.
  let working: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const done = working.then(run);
    working = done.catch(() => {});
    return done;
  };

  function wake(ms: number) {
    if (timer || isPaused || isClosed || due.size === 0) return;
    timer = setTimeout(() => {
      timer = null;
      const [id, at] = [...due].reduce((first, next) => (next[1] < first[1] ? next : first));
      const wait = at - Date.now();
      if (wait > 0 || options.isBusy?.()) return wake(Math.max(wait, pauseMs));
      due.delete(id);
      void inTurn(() => read(id))
        // Searching online still finds it, and the next change tries again.
        .catch(() => {})
        .finally(() => wake(pauseMs));
    }, ms);
  }

  async function read(id: string) {
    const open = options.inMemory?.(id);
    if (open) return texts.put(id, cutText(wordsOf(open), MAX_CHARS));
    const updates = await yjs.load(id);
    if (updates.length === 0) await texts.remove(id);
    else await texts.put(id, cutText(plainText(updates), MAX_CHARS));
  }

  const later = (id: string) => {
    due.set(id, Date.now() + settledMs);
    wake(settledMs);
  };

  return {
    storage: {
      ...yjs,
      async append(id, update) {
        await yjs.append(id, update);
        later(id);
      },
      async replace(id, state) {
        await yjs.replace(id, state);
        later(id);
      },
      async clear(id) {
        due.delete(id);
        await yjs.clear(id);
        // The access to it may have ended: its words go with it, not in a while.
        await inTurn(() => texts.remove(id));
      },
    },
    async catchUp() {
      const [stored, indexed] = await Promise.all([yjs.stored(), texts.indexed()]);
      const has = new Set(indexed);
      const here = new Set(stored);
      for (const id of indexed) if (!here.has(id)) await inTurn(() => texts.remove(id));
      for (const id of stored) if (!has.has(id) && !due.has(id)) due.set(id, 0);
      wake(pauseMs);
    },
    pause() {
      isPaused = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    resume() {
      isPaused = false;
      wake(pauseMs);
    },
    async close() {
      isClosed = true;
      if (timer) clearTimeout(timer);
      await working;
    },
  };
}
