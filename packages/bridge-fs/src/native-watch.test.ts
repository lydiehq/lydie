import { describe, expect, it } from "bun:test";

import type { Event, SubscribeCallback } from "@parcel/watcher";

import { createNativeWatch, watchSurely } from "./native-watch.ts";
import { waitFor } from "./test-utils.ts";

function setup(keep: boolean) {
  const made: { dir: string; callback: SubscribeCallback; ended: boolean }[] = [];
  let identity = "1";
  let failure: Error | null = null;
  let attempts = 0;
  const watch = createNativeWatch(
    async () => async (dir, callback) => {
      attempts++;
      if (failure) throw failure;
      const entry = { dir, callback, ended: false };
      made.push(entry);
      return {
        async unsubscribe() {
          entry.ended = true;
        },
      };
    },
    { keep, identity: async () => identity, retryDelays: [0] },
  );
  return {
    made,
    attempts: () => attempts,
    watch,
    replaceFolder: () => void (identity = "2"),
    fail: (error: Error | null) => void (failure = error),
  };
}

const event = (path: string): Event => ({ path, type: "update" });
const recorder = () => {
  const seen: string[] = [];
  const listener: SubscribeCallback = (error, events) => {
    seen.push(error ? `error ${error.message}` : events.map((e) => e.path).join(","));
  };
  return { seen, listener };
};

describe("native watching", () => {
  it("ends the subscription where that is safe", async () => {
    const { made, watch } = setup(false);
    const a = recorder();
    const handle = await watch("/a", [], a.listener);
    made[0]!.callback(null, [event("x")]);
    await handle.close();
    expect(a.seen).toEqual(["x"]);
    expect(made[0]!.ended).toBe(true);
  });

  it("is closed also when the subscription cannot be ended", async () => {
    // Linux ends the watch of a folder that is deleted by itself, and the library fails at that.
    let callback!: SubscribeCallback;
    const watch = createNativeWatch(
      async () => async (_dir, own) => {
        callback = own;
        return { unsubscribe: () => Promise.reject(new Error("Unable to remove watcher")) };
      },
      { keep: false },
    );
    const a = recorder();
    const handle = await watch("/a", [], a.listener);
    await handle.close();
    callback(null, [event("x")]);
    expect(a.seen).toEqual([]);
  });

  it("on Windows keeps the subscription, stops listening, and listens to it again", async () => {
    const { made, watch } = setup(true);
    const first = recorder();
    const handle = await watch("/a", [], first.listener);
    await handle.close();
    made[0]!.callback(null, [event("while closed")]);
    expect(made[0]!.ended).toBe(false);
    expect(first.seen).toEqual([]);

    const second = recorder();
    await watch("/a", [], second.listener);
    made[0]!.callback(null, [event("again")]);
    expect(made).toHaveLength(1);
    expect(second.seen).toEqual(["again"]);
  });

  it("on Windows shares one subscription among those that open a folder at once", async () => {
    const { made, watch } = setup(true);
    const a = recorder();
    const b = recorder();
    const [one] = await Promise.all([watch("/a", [], a.listener), watch("/a", [], b.listener)]);
    await watch("/b", [], a.listener);
    await watch("/a", ["**/.git"], a.listener);
    expect(made.map((m) => m.dir)).toEqual(["/a", "/b", "/a"]);
    await one.close();
    made[0]!.callback(null, [event("x")]);
    expect(a.seen).toEqual([]);
    expect(b.seen).toEqual(["x"]);
  });

  it("on Windows subscribes anew to another folder at the same path", async () => {
    const { made, watch, replaceFolder } = setup(true);
    await (await watch("/a", [], () => {})).close();
    replaceFolder();
    const a = recorder();
    await watch("/a", [], a.listener);
    expect(made.map((m) => m.ended)).toEqual([true, false]);
    made[1]!.callback(null, [event("x")]);
    expect(a.seen).toEqual(["x"]);
  });

  it("on Windows subscribes anew after one failed to start", async () => {
    const { made, watch, fail } = setup(true);
    fail(new Error("no access"));
    await expect(watch("/a", [], () => {})).rejects.toThrow("no access");
    fail(null);
    await watch("/a", [], () => {});
    expect(made).toHaveLength(1);
  });

  // The library ends a subscription after an error; watching must not stop silently.
  describe.each([false, true])("keep: %p", (keep) => {
    it("reports an error at once, subscribes again, and reports it once more", async () => {
      const { made, watch } = setup(keep);
      const a = recorder();
      await watch("/a", [], a.listener);
      made[0]!.callback(new Error("overflow"), []);
      expect(a.seen).toEqual(["error overflow"]);
      await waitFor(
        () => a.seen,
        (seen) => seen.length > 1,
      );
      expect(a.seen).toEqual(["error overflow", "error overflow"]);
      expect(made).toHaveLength(2);
      expect(made[0]!.ended).toBe(!keep);
      made[1]!.callback(null, [event("x")]);
      expect(a.seen).toEqual(["error overflow", "error overflow", "x"]);
    });

    it("keeps trying a folder it cannot subscribe to, and stops once closed", async () => {
      const { made, watch, fail, attempts } = setup(keep);
      const a = recorder();
      const handle = await watch("/a", [], a.listener);
      fail(new Error("gone"));
      made[0]!.callback(new Error("gone"), []);
      await waitFor(attempts, (n) => n >= 4);
      expect(a.seen).toEqual(["error gone"]);
      fail(null);
      await waitFor(
        () => a.seen,
        (seen) => seen.length > 1,
      );
      expect(a.seen).toEqual(["error gone", "error gone"]);
      expect(made).toHaveLength(2);

      made[1]!.callback(new Error("gone"), []);
      await handle.close();
      const after = attempts();
      // Proves nothing more is tried; a retry with no delay would have run by now.
      await new Promise((r) => setTimeout(r, 20));
      expect(attempts()).toBe(after);
    });
  });
});

describe("watching surely", () => {
  it("looks at everything once more when the folder is quiet, and no more often than allowed", async () => {
    const { made, watch } = setup(false);
    const { seen, listener } = recorder();
    const handle = await watchSurely(watch, { quietMs: 5, everyMs: 100_000 })("/a", [], listener);
    expect(seen).toEqual([]);
    made[0]!.callback(null, [event("x")]);
    // All that was left of a file made and deleted at once.
    made[0]!.callback(null, []);
    await waitFor(
      () => seen.length,
      (n) => n === 3,
    );
    expect(seen).toEqual(["x", "", "error Looking again"]);
    made[0]!.callback(null, [event("y")]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen.slice(3)).toEqual(["y"]);
    await handle.close();
  });
});
