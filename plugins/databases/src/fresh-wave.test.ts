import { expect, test } from "bun:test";

import { freshDelay } from "./AgentRun.tsx";

test("pages an agent adds together land one after another; a later batch starts over", () => {
  const t = 1_000_000;
  expect([freshDelay(t), freshDelay(t + 5), freshDelay(t + 9)]).toEqual([0, 70, 140]);
  // Rows keep joining the wave while they keep coming.
  expect(freshDelay(t + 300)).toBe(210);
  // After a pause, the next page is the first of a new wave.
  expect(freshDelay(t + 2000)).toBe(0);
  // However many arrive, none waits for ever.
  let last = 0;
  for (let i = 0; i < 100; i++) last = freshDelay(t + 2001);
  expect(last).toBe(2400);
});
