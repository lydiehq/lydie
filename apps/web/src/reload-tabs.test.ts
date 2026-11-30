import { expect, test } from "bun:test";

import { listenForReloadAll, reloadAllTabs } from "./reload-tabs.ts";

// One BroadcastChannel name in one origin: a message reaches every other channel.
function channels() {
  const all: FakeChannel[] = [];
  class FakeChannel extends EventTarget {
    constructor() {
      super();
      all.push(this);
    }
    postMessage(data: unknown) {
      for (const other of all) {
        if (other !== this) other.dispatchEvent(new MessageEvent("message", { data }));
      }
    }
    close() {}
  }
  return () => new FakeChannel() as unknown as BroadcastChannel;
}

test("reloads every listening tab, then the one that asked", () => {
  const channel = channels();
  const reloads: string[] = [];
  listenForReloadAll({ channel: channel(), reload: () => reloads.push("a") });
  const stopB = listenForReloadAll({ channel: channel(), reload: () => reloads.push("b") });
  reloadAllTabs({ channel: channel(), reload: () => reloads.push("asker") });
  expect(reloads).toEqual(["a", "b", "asker"]);

  stopB();
  reloads.length = 0;
  reloadAllTabs({ channel: channel(), reload: () => reloads.push("asker") });
  expect(reloads).toEqual(["a", "asker"]);
});

test("other messages on the channel are ignored", () => {
  const channel = channels();
  const reloads: string[] = [];
  listenForReloadAll({ channel: channel(), reload: () => reloads.push("a") });
  channel().postMessage({ type: "hello" });
  channel().postMessage(null);
  expect(reloads).toEqual([]);
});
