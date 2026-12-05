import { describe, expect, it } from "bun:test";

import type { Event, SubscribeCallback } from "@parcel/watcher";

import { createNativeWatch } from "./native-watch.ts";

function setup(keep: boolean) {
  const made: { dir: string; callback: SubscribeCallback; ended: boolean }[] = [];
  let identity = "1";
  let failure: Error | null = null;
  const watch = createNativeWatch(
    async () => async (dir, callback) => {
      if (failure) throw failure;
      const entry = { dir, callback, ended: false };
      made.push(entry);
      return {
        async unsubscribe() {
          entry.ended = true;
        },
      };
    },
    { keep, identity: async () => identity },
  );
  return {
    made,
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

  it("on Windows subscribes anew after one failed, at the start or later", async () => {
    const { made, watch, fail } = setup(true);
    fail(new Error("no access"));
    await expect(watch("/a", [], () => {})).rejects.toThrow("no access");
    fail(null);
    const a = recorder();
    await watch("/a", [], a.listener);
    made[0]!.callback(new Error("overflow"), []);
    expect(a.seen).toEqual(["error overflow"]);
    await watch("/a", [], () => {});
    expect(made).toHaveLength(2);
  });
});
