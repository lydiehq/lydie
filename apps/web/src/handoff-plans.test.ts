import { expect, test } from "bun:test";

import type { HandoffPlanHandle } from "@lydie/plugin-api/hosted";

import { handoffPlans } from "./handoff-plans.ts";

const handle = () => ({ summary: {}, target: {} }) as unknown as HandoffPlanHandle;

function controlled<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

test("a plan running is joined, not run twice", async () => {
  const plans = handoffPlans<string, string>();
  const h = handle();
  plans.add(h, "plan");
  const running = controlled<string>();
  let runs = 0;
  const start = () => {
    runs++;
    return running.promise;
  };
  const a = plans.run(h, start);
  const b = plans.run(h, start);
  await Promise.resolve();
  expect(plans.status(h)?.kind).toBe("running");
  running.resolve("done");
  expect(await a).toBe("done");
  expect(await b).toBe("done");
  expect(runs).toBe(1);
  expect(plans.status(h)?.kind).toBe("done");
});

test("a failed run can run again", async () => {
  const plans = handoffPlans<string, string>();
  const h = handle();
  plans.add(h, "plan");
  await expect(plans.run(h, async () => Promise.reject(new Error("offline")))).rejects.toThrow(
    "offline",
  );
  expect(plans.status(h)?.kind).toBe("failed");
  expect(await plans.run(h, async (plan) => `${plan} again`)).toBe("plan again");
});

test("an unknown plan is refused", async () => {
  const plans = handoffPlans<string, string>();
  await expect(plans.run(handle(), async () => "x")).rejects.toThrow("Unknown hand-off plan");
});
