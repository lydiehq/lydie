import type { LiveHandle, LiveState } from "@lydie/plugin-api/core";

// A running query: `start` begins delivering states and returns a stop function. `now` skips the
// registry's batching: an optimistic patch is made in an input's handler and must paint in that
// task, not a frame later (LYD-319).
export type LiveSource<T> = (
  emit: (state: LiveState<T>, options?: { now?: boolean }) => void,
) => () => void;

const LOADING: LiveState<never> = Object.freeze({
  data: Object.freeze([]) as readonly never[],
  isLoading: true,
  error: undefined,
});

export type LiveRegistry = {
  // `lingerMs` overrides the registry's for this query (windows of a scrolled list linger less).
  get<T>(key: string, source: () => LiveSource<T>, options?: { lingerMs?: number }): LiveHandle<T>;
  // The running query with this key, if any (does not start one).
  peek<T>(key: string): LiveHandle<T> | undefined;
  size(): number;
  // Running queries that have no first result yet.
  loading(): number;
  close(): void;
};

// Dedupes live queries by key, starts them on the first subscriber, and keeps them running for
// `lingerMs` after the last one leaves so a remount (a tab coming back) is instant. `schedule`
// batches listener notifications (per frame in a browser).
export function createLiveRegistry(
  options: { lingerMs?: number; schedule?: (flush: () => void) => void } = {},
): LiveRegistry {
  const lingerMs = options.lingerMs ?? 10_000;
  const schedule = options.schedule;
  type Running = LiveHandle<unknown> & { stop(): void };
  const handles = new Map<string, Running>();
  // Every handle whose source runs, also one started again from a handle kept past its shutdown
  // while another took its key: `close` stops them all.
  const running = new Set<Running>();
  let closed = false;

  function create<T>(key: string, source: LiveSource<T>, linger = lingerMs) {
    let state: LiveState<T> = LOADING;
    let run:
      | { kind: "idle" }
      | { kind: "running"; stop: () => void }
      | { kind: "lingering"; stop: () => void; timer: ReturnType<typeof setTimeout> } = {
      kind: "idle",
    };
    let pending = false;
    const listeners = new Set<() => void>();

    const notify = () => {
      pending = false;
      for (const listener of [...listeners]) listener();
    };
    const emit = (next: LiveState<T>, emitOptions?: { now?: boolean }) => {
      if (next === state || run.kind === "idle") return;
      state = next;
      if (!schedule || emitOptions?.now) return notify();
      if (pending) return;
      pending = true;
      schedule(() => {
        if (pending) notify();
      });
    };
    const shutdown = () => {
      if (run.kind === "lingering") clearTimeout(run.timer);
      const was = run;
      run = { kind: "idle" };
      running.delete(handle);
      if (handles.get(key) === handle) handles.delete(key);
      if (was.kind !== "idle") was.stop();
      state = LOADING;
    };

    const handle: Running = {
      key,
      getSnapshot: () => state as LiveState<unknown>,
      subscribe(listener: () => void) {
        if (closed) return () => {};
        listeners.add(listener);
        if (run.kind === "lingering") {
          clearTimeout(run.timer);
          run = { kind: "running", stop: run.stop };
        } else if (run.kind === "idle") {
          if (!handles.has(key)) handles.set(key, handle);
          running.add(handle);
          run = { kind: "running", stop: () => {} };
          const stop = source(emit);
          if (run.kind === "running") run = { kind: "running", stop };
          else stop();
        }
        return () => {
          if (!listeners.delete(listener)) return;
          if (listeners.size > 0 || run.kind !== "running") return;
          if (linger <= 0) return shutdown();
          run = { kind: "lingering", stop: run.stop, timer: setTimeout(shutdown, linger) };
        };
      },
      stop: shutdown,
    };
    return handle;
  }

  return {
    get<T>(key: string, source: () => LiveSource<T>, options?: { lingerMs?: number }) {
      let handle = handles.get(key);
      if (!handle) {
        handle = create(key, source(), options?.lingerMs);
        if (!closed) handles.set(key, handle);
      }
      return handle as unknown as LiveHandle<T>;
    },
    peek: <T>(key: string) => handles.get(key) as unknown as LiveHandle<T> | undefined,
    size: () => handles.size,
    loading() {
      let count = 0;
      for (const handle of running) if (handle.getSnapshot().isLoading) count += 1;
      return count;
    },
    close() {
      closed = true;
      for (const handle of [...running, ...handles.values()]) handle.stop();
    },
  };
}

// Stable key for a query name and JSON params (object keys sorted, undefined dropped).
export function liveKey(name: string, params: unknown): string {
  return `${name}:${stableJson(params)}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

// Keeps unchanged rows (by key, compared as JSON) as the same objects as in `previous`, and returns
// `previous` itself when nothing changed. For sources that produce fresh objects each run.
export function stabilize<T>(
  previous: readonly T[],
  next: readonly T[],
  key: (row: T) => string,
): readonly T[] {
  const old = new Map<string, { row: T; json: string }>();
  for (const row of previous) old.set(key(row), { row, json: JSON.stringify(row) });
  let same = previous.length === next.length;
  const out = next.map((row, i) => {
    const hit = old.get(key(row));
    const kept = hit && hit.json === JSON.stringify(row) ? hit.row : row;
    if (kept !== previous[i]) same = false;
    return kept;
  });
  return same ? previous : out;
}

// Per-frame scheduling where there are frames; a microtask elsewhere (tests, Node).
export function frameScheduler(): (flush: () => void) => void {
  const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number })
    .requestAnimationFrame;
  if (typeof raf === "function") return (flush) => raf(flush);
  return (flush) => queueMicrotask(flush);
}
