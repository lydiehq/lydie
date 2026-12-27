export type ChunkState<T> =
  | { status: "idle" }
  | { status: "loading"; promise: Promise<T> }
  | { status: "ready"; value: T }
  | { status: "failed"; error: unknown };

export type LazyChunk<T> = {
  // Starts the load when idle or failed (a retry); otherwise the load under way or its value.
  load: () => Promise<T>;
  get: () => ChunkState<T>;
  value: () => T | null;
  subscribe: (listener: () => void) => () => void;
};

// Code loaded on first use. A failed load is a state of its own that `load()` leaves, so one
// network error never leaves the chunk unloadable for the rest of the session.
export function lazyChunk<T>(loader: () => Promise<T>): LazyChunk<T> {
  let state: ChunkState<T> = { status: "idle" };
  const listeners = new Set<() => void>();
  const set = (next: ChunkState<T>) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const load = (): Promise<T> => {
    if (state.status === "ready") return Promise.resolve(state.value);
    if (state.status === "loading") return state.promise;
    const promise = Promise.resolve()
      .then(loader)
      .then(
        (value) => {
          if (state.status === "loading" && state.promise === promise)
            set({ status: "ready", value });
          return value;
        },
        (error: unknown) => {
          if (state.status === "loading" && state.promise === promise)
            set({ status: "failed", error });
          throw error;
        },
      );
    set({ status: "loading", promise });
    return promise;
  };
  return {
    load,
    get: () => state,
    value: () => (state.status === "ready" ? state.value : null),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
