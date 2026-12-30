import { afterEach, expect, jest, test } from "bun:test";

import { createLiveCache } from "./live-cache.ts";
import type { StoreQuery } from "./queries.ts";
import type { LiveQuery, Store } from "./store.ts";

function fakeStore() {
  const opened: { closed: boolean }[] = [];
  const store: Pick<Store, "live" | "liveView"> = {
    liveView: () => {
      throw new Error("Not a view");
    },
    live: (() => {
      const state = { closed: false };
      opened.push(state);
      return {
        state: { data: [], isLoading: false, error: null },
        subscribe: () => () => {},
        close: async () => void (state.closed = true),
      } as unknown as LiveQuery<unknown>;
    }) as Store["live"],
  };
  return { store, opened };
}

afterEach(() => {
  jest.useRealTimers();
});

const query = { sql: "select 1", parameters: [] } as unknown as StoreQuery<unknown>;

test("an old entry's release leaves the newer entry for the same query alone", () => {
  jest.useFakeTimers();
  const { store, opened } = fakeStore();
  const cache = createLiveCache(store, 5);
  const first = cache.get(query);
  const off = first.subscribe(() => {});
  cache.close();
  const second = cache.get(query);
  second.subscribe(() => {});
  // The first entry's last reader leaves: it must not drop the second from the cache.
  off();
  jest.advanceTimersByTime(20);
  expect(cache.get(query)).toBe(second);
  expect(opened.length).toBe(2);
  expect(opened[1]?.closed).toBe(false);
});

test("a query asked for again as its time runs out is still open for the reader who then comes", () => {
  jest.useFakeTimers();
  const { store, opened } = fakeStore();
  const cache = createLiveCache(store, 10);
  cache.get(query);
  jest.advanceTimersByTime(9);
  // A screen's render asks, and reads once it is on the screen.
  const entry = cache.get(query);
  jest.advanceTimersByTime(9);
  const off = entry.subscribe(() => {});
  jest.advanceTimersByTime(100);
  expect(opened).toEqual([{ closed: false }]);
  off();
  jest.advanceTimersByTime(10);
  expect(opened).toEqual([{ closed: true }]);
});
