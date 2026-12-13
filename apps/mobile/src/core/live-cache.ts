// Live queries by what they ask, shared and kept a little after the last reader leaves: a row
// pressed in a list starts its page's query, so the page has its content in the first frame.
import type { LiveQuery, LiveState, Store, StoreQuery } from "@lydie/store";

const LINGER_MS = 10_000;

export type LiveEntry<T> = {
  getSnapshot: () => LiveState<T>;
  subscribe: (listener: () => void) => () => void;
};

export type LiveCache = {
  // Starts the query if nothing has; without a subscriber it closes again after the linger.
  get<T>(query: StoreQuery<T>): LiveEntry<T>;
  close(): void;
};

type Held = { live: LiveQuery<unknown>; entry: LiveEntry<unknown>; release(): void };

export function createLiveCache(store: Pick<Store, "live">, lingerMs = LINGER_MS): LiveCache {
  const held = new Map<string, Held>();

  const start = (key: string, query: StoreQuery<unknown>): Held => {
    const live = store.live(query);
    let readers = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const release = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      held.delete(key);
      void live.close();
    };
    const linger = () => {
      if (timer) clearTimeout(timer);
      timer = readers === 0 ? setTimeout(release, lingerMs) : null;
    };
    linger();
    return {
      live,
      release,
      entry: {
        getSnapshot: () => live.state,
        subscribe(listener) {
          readers++;
          linger();
          const off = live.subscribe(listener);
          return () => {
            off();
            readers--;
            linger();
          };
        },
      },
    };
  };

  return {
    get<T>(query: StoreQuery<T>) {
      const key = `${query.sql}\u0000${JSON.stringify(query.parameters)}`;
      let found = held.get(key);
      if (!found) {
        found = start(key, query as StoreQuery<unknown>);
        held.set(key, found);
      }
      return found.entry as LiveEntry<T>;
    },
    close() {
      for (const { release } of [...held.values()]) release();
    },
  };
}
