import { expect, test } from "bun:test";

import { createPace } from "./pace.ts";

test("long work lets others go first, short work does not wait", async () => {
  let others = 0;
  const timer = setInterval(() => others++, 1);
  try {
    const pause = createPace(5);
    await pause();
    expect(others).toBe(0);
    for (let i = 0; i < 4; i++) {
      const end = performance.now() + 6;
      while (performance.now() < end);
      await pause();
    }
    expect(others).toBeGreaterThanOrEqual(3);
  } finally {
    clearInterval(timer);
  }
});
