import { describe, expect, test } from "bun:test";

import type { LiveHandle, LiveState } from "./backend.ts";
import { settled } from "./live-settled.ts";

function handle(isLoading: boolean) {
  let state: LiveState<number> = { data: [], isLoading, error: undefined };
  const listeners = new Set<() => void>();
  const live: LiveHandle<number> & { emit: (next: LiveState<number>) => void } = {
    key: "k",
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    emit: (next) => {
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
  return { live, listeners };
}

describe("settled", () => {
  test("nothing to wait for when the query has its result", () => {
    expect(settled(handle(false).live)).toBeUndefined();
  });

  test("resolves on the first result and lets the query go", async () => {
    const { live, listeners } = handle(true);
    const waiting = settled(live);
    expect(listeners.size).toBe(1);
    live.emit({ data: [1], isLoading: false, error: undefined });
    await waiting;
    expect(listeners.size).toBe(0);
  });

  test("lets go of a query that never stops loading", async () => {
    const { live, listeners } = handle(true);
    await settled(live, 5);
    expect(listeners.size).toBe(0);
  });
});
