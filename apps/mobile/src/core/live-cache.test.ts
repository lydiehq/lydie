import { expect, test } from "bun:test";

import type { LiveQuery, Store, StoreQuery } from "@lydie/store";

import { createLiveCache } from "./live-cache.ts";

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

const query = { sql: "select 1", parameters: [] } as unknown as StoreQuery<unknown>;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("an old entry's release leaves the newer entry for the same query alone", async () => {
  const { store, opened } = fakeStore();
  const cache = createLiveCache(store, 5);
  const first = cache.get(query);
  const off = first.subscribe(() => {});
  cache.close();
  const second = cache.get(query);
  second.subscribe(() => {});
  // The first entry's last reader leaves: it must not drop the second from the cache.
  off();
  await wait(20);
  expect(cache.get(query)).toBe(second);
  expect(opened.length).toBe(2);
  expect(opened[1]?.closed).toBe(false);
});
