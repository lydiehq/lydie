import { after, same } from "./case.ts";
import type { HostCase } from "./case.ts";

export const time: HostCase[] = [
  {
    global: "setTimeout",
    name: "runs after every microtask, also those that microtasks add",
    async run(scope) {
      const order: string[] = [];
      const timer = new Promise<void>((resolve) =>
        scope.setTimeout(() => {
          order.push("timer");
          resolve();
        }, 0),
      );
      scope.queueMicrotask(() => {
        order.push("one");
        void Promise.resolve().then(() => order.push("two"));
      });
      await timer;
      return same(order, ["one", "two", "timer"]);
    },
  },
  {
    global: "setTimeout",
    name: "of one moment run in the order they were asked for, a shorter one first",
    async run(scope) {
      const order: number[] = [];
      scope.setTimeout(() => order.push(3), 30);
      scope.setTimeout(() => order.push(1), 5);
      scope.setTimeout(() => order.push(2), 5);
      await after(scope, 60);
      return same(order, [1, 2, 3]);
    },
  },
  {
    global: "setTimeout",
    name: "lets microtasks run between two that are due at once",
    async run(scope) {
      const order: string[] = [];
      scope.setTimeout(() => {
        order.push("one");
        void Promise.resolve().then(() => order.push("its microtask"));
      }, 0);
      scope.setTimeout(() => order.push("two"), 0);
      await after(scope, 20);
      return same(order, ["one", "its microtask", "two"]);
    },
  },
  {
    global: "setTimeout",
    name: "never runs early, nor at once when it has no delay",
    async run(scope) {
      const start = scope.performance.now();
      let isDone = false;
      scope.setTimeout(() => (isDone = true));
      const atOnce = isDone;
      await after(scope, 50);
      const took = scope.performance.now() - start;
      // A clock of whole milliseconds may say one less.
      return same([atOnce, took >= 49, took < 2_000], [false, true, true]);
    },
  },
  {
    global: "clearTimeout",
    name: "stops one that waits; nothing, or one that has run, is let be",
    async run(scope) {
      const ran: string[] = [];
      const stopped = scope.setTimeout(() => ran.push("stopped"), 5);
      scope.clearTimeout(stopped);
      const done = scope.setTimeout(() => ran.push("done"), 0);
      await after(scope, 20);
      scope.clearTimeout(done);
      scope.clearTimeout(undefined);
      return same(ran, ["done"]);
    },
  },
  {
    global: "setInterval",
    name: "goes on until it is cleared, also from within",
    async run(scope) {
      let times = 0;
      await new Promise<void>((resolve) => {
        const timer = scope.setInterval(() => {
          if (++times < 3) return;
          scope.clearInterval(timer);
          resolve();
        }, 2);
      });
      await after(scope, 20);
      return same(times, 3);
    },
  },
  {
    global: "queueMicrotask",
    name: "is in one queue with promises",
    async run(scope) {
      const order: number[] = [];
      void Promise.resolve().then(() => order.push(1));
      scope.queueMicrotask(() => order.push(2));
      void Promise.resolve().then(() => order.push(3));
      const atOnce = order.length;
      await after(scope, 0);
      return same([atOnce, order], [0, [1, 2, 3]]);
    },
  },
  {
    global: "performance",
    name: "goes up with time and never down",
    async run(scope) {
      const { performance } = scope;
      const start = performance.now();
      let last = start;
      let isDown = false;
      for (let i = 0; i < 1_000; i++) {
        const now = performance.now();
        isDown ||= now < last;
        last = now;
      }
      await after(scope, 20);
      const passed = performance.now() - start;
      return same([isDown, passed >= 19 && passed < 2_000], [false, true]);
    },
  },
  {
    global: "console",
    name: "takes whatever is said, and throws nothing",
    run({ console }) {
      const cause = new Error("The cause");
      console.warn("The host suite says this", undefined, null, 1, { a: [1] }, () => {});
      console.error("and this", new Error("An error", { cause }));
      return null;
    },
  },
];
