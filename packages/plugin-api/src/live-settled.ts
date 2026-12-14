import type { LiveHandle } from "./backend.ts";

// A query still loading after this is let go: it would otherwise be held forever.
const SETTLE_LIMIT_MS = 10_000;

// Nothing when the query has its first result, else a promise for it (the query is held until
// then, or until SETTLE_LIMIT_MS).
export function settled<T>(handle: LiveHandle<T>, limitMs = SETTLE_LIMIT_MS): void | Promise<void> {
  if (!handle.getSnapshot().isLoading) return;
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      off?.();
      resolve();
    };
    const check = () => {
      if (!handle.getSnapshot().isLoading) finish();
    };
    const limit = setTimeout(finish, limitMs);
    off = handle.subscribe(check);
    if (done) off();
    else check();
  });
}
