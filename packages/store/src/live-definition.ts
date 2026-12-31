import type { DatabaseDefinition, DatabaseProperty } from "@lydie/contract";

import { queries } from "./queries.ts";
import type { LiveQuery, LiveState, Store } from "./store.ts";

const LOADING: LiveState<never> = Object.freeze({
  data: Object.freeze([]) as readonly never[],
  isLoading: true,
  error: undefined,
});

// Several live queries combined into one: re-derived whenever one of them emits new data.
function combine<T>(
  parts: readonly LiveQuery<unknown>[],
  derive: () => readonly T[],
): LiveQuery<T> {
  let state: LiveState<T> = LOADING;
  let last: readonly unknown[] = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  // Whether there is something new to emit.
  const read = (): boolean => {
    const states = parts.map((p) => p.state);
    if (states.some((s) => s.isLoading)) return false;
    const error = states.find((s) => s.error)?.error;
    const data = states.map((s) => s.data);
    if (
      !state.isLoading &&
      error === state.error &&
      data.length === last.length &&
      data.every((d, i) => d === last[i])
    ) {
      return false;
    }
    last = data;
    state = { data: error ? state.data : derive(), isLoading: false, error };
    return true;
  };
  const update = () => {
    if (read()) emit();
  };
  const offs = parts.map((p) => p.subscribe(update));
  update();
  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh(done) {
      let left = parts.length;
      for (const part of parts) {
        part.refresh(() => {
          if (--left > 0) return;
          const news = read();
          done();
          if (news) emit();
        });
      }
    },
    async close() {
      for (const off of offs) off();
      listeners.clear();
      await Promise.all(parts.map((p) => p.close()));
    },
  };
}

function toDefinition(
  database: DatabaseDefinition["database"] | undefined,
  properties: readonly DatabaseProperty[],
  views: readonly DatabaseDefinition["views"][number][],
): DatabaseDefinition[] {
  return database && !database.deletedAt
    ? [{ database, properties: [...properties], views: [...views] }]
    : [];
}

// A database's settings, live properties and views as one row; none when it is not a live database
// (also once it was turned back into a page).
export function liveDefinition(
  store: Pick<Store, "live">,
  id: string,
): LiveQuery<DatabaseDefinition> {
  const database = store.live(queries.database(id));
  const properties = store.live(queries.databaseProperties(id));
  const views = store.live(queries.databaseViews(id));
  return combine([database, properties, views], () =>
    toDefinition(database.state.data[0], properties.state.data, views.state.data),
  );
}

export async function queryDefinition(
  store: Pick<Store, "query">,
  id: string,
): Promise<DatabaseDefinition[]> {
  const [database, properties, views] = await Promise.all([
    store.query(queries.database(id)),
    store.query(queries.databaseProperties(id)),
    store.query(queries.databaseViews(id)),
  ]);
  return toDefinition(database[0], properties, views);
}
