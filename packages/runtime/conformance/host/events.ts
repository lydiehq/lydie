import { after, same, thrown } from "./case.ts";
import type { HostCase } from "./case.ts";

const nameOf = (reason: unknown) => (reason as Error | undefined)?.name;

export const events: HostCase[] = [
  {
    global: "AbortController",
    name: "tells its listeners once, and keeps the first reason",
    run({ AbortController }) {
      const all = new AbortController();
      const told: string[] = [];
      const removed = () => told.push("removed");
      all.signal.addEventListener("abort", () => told.push("one"));
      all.signal.addEventListener("abort", () => told.push("two"), { once: true });
      all.signal.addEventListener("abort", removed);
      all.signal.removeEventListener("abort", removed);
      const before = all.signal.aborted;
      all.abort("first");
      all.abort("second");
      return same(
        [before, all.signal.aborted, all.signal.reason, told],
        [false, true, "first", ["one", "two"]],
      );
    },
  },
  {
    global: "AbortController",
    name: "without a reason has an AbortError, which `throwIfAborted` throws",
    async run({ AbortController }) {
      const controller = new AbortController();
      const before = await thrown(() => controller.signal.throwIfAborted());
      controller.abort();
      return same(
        [
          before,
          nameOf(controller.signal.reason),
          await thrown(() => controller.signal.throwIfAborted()),
        ],
        [null, "AbortError", "AbortError"],
      );
    },
  },
  {
    global: "AbortSignal",
    name: "any: goes with the first of them, or has gone already",
    run({ AbortController, AbortSignal }) {
      const [one, two] = [new AbortController(), new AbortController()];
      const any = AbortSignal.any([one.signal, two.signal]);
      const before = any.aborted;
      two.abort("two");
      one.abort("one");
      const late = AbortSignal.any([new AbortController().signal, one.signal]);
      return same(
        [before, any.aborted, any.reason, late.aborted, late.reason],
        [false, true, "two", true, "one"],
      );
    },
  },
  {
    global: "AbortSignal",
    name: "timeout: a TimeoutError, in its time",
    async run(scope) {
      const signal = scope.AbortSignal.timeout(20);
      const before = signal.aborted;
      await after(scope, 80);
      return same([before, signal.aborted, nameOf(signal.reason)], [false, true, "TimeoutError"]);
    },
  },
  {
    global: "Headers",
    name: "know a name in any case, and copy others",
    run({ Headers }) {
      const from = new Headers({ "Content-Type": "text/plain", "X-A": "1" });
      const copy = new Headers(from);
      copy.set("x-a", "2");
      return same(
        [
          copy.get("CONTENT-TYPE"),
          copy.get("X-A"),
          from.get("x-a"),
          copy.has("X-a"),
          copy.get("none"),
          new Headers().has("a"),
        ],
        ["text/plain", "2", "1", true, null, false],
      );
    },
  },
  {
    global: "Response",
    name: "made here, answers as one that came",
    async run({ Response }) {
      const init = { status: 426, headers: { "content-type": "application/json" } };
      const answer = new Response('{"a":"ø"}', init);
      return same(
        [
          answer.ok,
          answer.status,
          answer.headers.get("Content-Type"),
          await answer.json(),
          new Response("").ok,
        ],
        [false, 426, "application/json", { a: "ø" }, true],
      );
    },
  },
  {
    global: "ReadableStream",
    name: "asks its source for more as it is read, until that ends",
    async run({ ReadableStream }) {
      let asked = 0;
      let controller!: { enqueue(chunk: number): void; close(): void };
      const stream = new ReadableStream<number>({
        start(given) {
          controller = given;
        },
        async pull() {
          asked++;
          if (asked === 3) return controller.close();
          controller.enqueue(asked);
          if (asked === 2) controller.enqueue(20);
        },
      });
      const reader = stream.getReader();
      const have: unknown[] = [];
      for (let next = await reader.read(); !next.done; next = await reader.read())
        have.push(next.value);
      return same([have, (await reader.read()).done], [[1, 2, 20], true]);
    },
  },
  {
    global: "ReadableStream",
    name: "fails its reader with what the source failed with, and tells a source it was let go of",
    async run({ ReadableStream }) {
      const failing = new ReadableStream<number>({
        pull: () => Promise.reject(new RangeError("no")),
      });
      const failed = await thrown(() => failing.getReader().read());
      let isCancelled = false;
      const left = new ReadableStream<number>({
        async cancel() {
          isCancelled = true;
        },
      });
      await left.getReader().cancel();
      return same([failed, isCancelled], ["RangeError", true]);
    },
  },
];
