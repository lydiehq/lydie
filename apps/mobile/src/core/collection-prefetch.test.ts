import { afterEach, beforeEach, expect, jest, test } from "bun:test";

import { createRowPrefetch } from "./collection-prefetch";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

test("only the rows a scroll rests on are fetched, once, and none after leaving", () => {
  const fetched: (readonly string[])[] = [];
  const rows = createRowPrefetch((ids) => fetched.push(ids));
  rows.show(["a", "b"]);
  jest.advanceTimersByTime(100);
  rows.show(["b", "c"]);
  // Drawn again meanwhile, which must not put it off.
  jest.advanceTimersByTime(200);
  rows.show(["b", "c"]);
  jest.advanceTimersByTime(100);
  expect(fetched).toEqual([["b", "c"]]);
  rows.show(["b", "c"]);
  jest.advanceTimersByTime(1000);
  expect(fetched).toHaveLength(1);
  rows.show(["d"]);
  rows.close();
  jest.advanceTimersByTime(1000);
  expect(fetched).toHaveLength(1);
});
