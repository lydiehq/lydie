// Live queries by what they ask, shared and kept a little after the last reader leaves: a row
// pressed in a list starts its page's query, so the page has its content in the first frame.
import type { DatabaseDefinition } from "@lydie/contract";
import type { ViewItem, ViewParams } from "@lydie/contract/collection";

import { liveDefinition } from "./live-definition.ts";
import type { StoreQuery } from "./queries.ts";
import type { LiveQuery, LiveState, Store } from "./store.ts";

const LINGER_MS = 10_000;
// Each window of a view runs again on every change to its collection, and scrolling leaves many.
const VIEW_LINGER_MS = 1000;

export type LiveEntry<T> = {
  getSnapshot: () => LiveState<T>;
  subscribe: (listener: () => void) => () => void;
};

export type LiveCache = {
  // Starts the query if nothing has; without a subscriber it closes again after the linger.
  get<T>(query: StoreQuery<T>): LiveEntry<T>;
  // One row while the page is a collection, none otherwise.
  definition(id: string): LiveEntry<DatabaseDefinition>;
  view(params: ViewParams): LiveEntry<ViewItem>;
  close(): void;
};

type Held = {
  live: LiveQuery<unknown>;
  entry: LiveEntry<unknown>;
  release: () => void;
  // Starts the linger over, while nobody reads it.
  linger: () => void;
};

export function createLiveCache(
  store: Pick<Store, "live" | "liveView">,
  lingerMs = LINGER_MS,
): LiveCache {
  const held = new Map<string, Held>();

  const start = (key: string, live: LiveQuery<unknown>, lingerFor: number): Held => {
    let readers = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let released = false;
    const release = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (released) return;
      released = true;
      // A later query for the same key may hold it by now.
      if (held.get(key) === self) held.delete(key);
      void live.close();
    };
    const linger = () => {
      if (timer) clearTimeout(timer);
      timer = readers === 0 && !released ? setTimeout(release, lingerFor) : null;
    };
    linger();
    const self: Held = {
      live,
      release,
      linger,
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
    return self;
  };

  function entryOf<T>(key: string, open: () => LiveQuery<T>, lingerFor = lingerMs): LiveEntry<T> {
    let found = held.get(key);
    if (!found) {
      found = start(key, open(), lingerFor);
      held.set(key, found);
    } else found.linger();
    return found.entry as LiveEntry<T>;
  }

  return {
    get: (query) =>
      entryOf(`${query.sql}\u0000${JSON.stringify(query.parameters)}`, () => store.live(query)),
    definition: (id) => entryOf(`definition\u0000${id}`, () => liveDefinition(store, id)),
    view: (params) =>
      entryOf(
        `view\u0000${JSON.stringify(params)}`,
        () => store.liveView(params),
        Math.min(lingerMs, VIEW_LINGER_MS),
      ),
    close() {
      for (const { release } of [...held.values()]) release();
    },
  };
}
