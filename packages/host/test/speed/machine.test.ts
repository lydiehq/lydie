import { expect, test } from "bun:test";

import { judge } from "./budgets.ts";
import { bunClock } from "./machine.ts";

// The check that uses it runs on Linux and macOS.
test.skipIf(process.platform === "win32")(
  "work shorter than a tick of the system takes time",
  () => {
    const clock = bunClock();
    const times = Array.from({ length: 200 }, () => {
      const spent = clock.start();
      const until = performance.now() + 0.2;
      while (performance.now() < until);
      return spent();
    });
    // Most: a busy machine may take the thread's turn away in one of them.
    expect(times.filter((ms) => ms > 0.02 && ms < 2).length).toBeGreaterThan(150);
    expect(clock.pace()).toBeGreaterThan(0.1);
  },
);

test("what was not measured is not within its budget", () => {
  const work = { settledMs: 1, sqlMs: 0, pace: 1, statements: 1, reruns: 0, runs: 5 };
  expect(judge("small", "query, cold: getDoc", { ...work, ms: 1 }).verdict).toBe("ok");
  for (const ms of [Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => judge("small", "query, cold: getDoc", { ...work, ms })).toThrow("not measured");
});
