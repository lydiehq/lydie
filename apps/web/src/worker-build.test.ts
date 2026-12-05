import { describe, expect, test } from "bun:test";

import { databaseWorkerUrl, watchWorkerBuild } from "./worker-build.ts";

// Channels of one name in one origin: a message reaches every other one, not the sender.
function channels() {
  const all: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor() {
      all.push(this);
    }
    postMessage(data: unknown) {
      for (const other of all) {
        if (other !== this) other.onmessage?.({ data } as MessageEvent);
      }
    }
    close() {}
  }
  return () => new FakeChannel() as unknown as BroadcastChannel;
}

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function tab(channel: () => BroadcastChannel, worker: string | null, storage = memoryStorage()) {
  const replaced: string[] = [];
  const stop = watchWorkerBuild({
    worker,
    channel: channel(),
    storage,
    onReplaced: (by) => replaced.push(by),
  });
  return { replaced, stop, storage };
}

describe("watchWorkerBuild", () => {
  test("a tab on another worker replaces the open ones; the same worker does not", () => {
    const channel = channels();
    const old1 = tab(channel, "/assets/worker-OLD.js");
    const old2 = tab(channel, "/assets/worker-OLD.js");
    expect(old1.replaced).toEqual([]);

    const fresh = tab(channel, "/assets/worker-NEW.js");
    expect(old1.replaced).toEqual(["/assets/worker-NEW.js"]);
    expect(old2.replaced).toEqual(["/assets/worker-NEW.js"]);
    expect(fresh.replaced).toEqual([]);

    // Once is enough: the tab is already going.
    tab(channel, "/assets/worker-NEWER.js");
    expect(old1.replaced).toHaveLength(1);
    expect(fresh.replaced).toEqual(["/assets/worker-NEWER.js"]);
  });

  test("without a worker (the dev server) nothing is announced or replaced", () => {
    const channel = channels();
    const known = tab(channel, "/assets/worker-A.js");
    const unknown = tab(channel, null);
    tab(channel, "/assets/worker-B.js");
    expect(known.replaced).toEqual(["/assets/worker-B.js"]);
    expect(unknown.replaced).toEqual([]);
  });

  test("a reload that still runs another build than the tab that replaced it does not loop", () => {
    const channel = channels();
    const storage = memoryStorage();
    storage.setItem("lydie:worker-replaced-by", "/assets/worker-NEW.js");
    // The reload came back on the old build (a cache): it stays instead of reloading again.
    const reloaded = tab(channel, "/assets/worker-OLD.js", storage);
    tab(channel, "/assets/worker-NEW.js");
    expect(reloaded.replaced).toEqual([]);
    expect(storage.getItem("lydie:worker-replaced-by")).toBeNull();
  });

  test("a reload that came back on the new build takes part as usual", () => {
    const channel = channels();
    const storage = memoryStorage();
    storage.setItem("lydie:worker-replaced-by", "/assets/worker-NEW.js");
    const reloaded = tab(channel, "/assets/worker-NEW.js", storage);
    tab(channel, "/assets/worker-NEWER.js");
    expect(reloaded.replaced).toEqual(["/assets/worker-NEWER.js"]);
  });
});

describe("databaseWorkerUrl", () => {
  const doc = (text: string | null) =>
    ({
      getElementById: (id: string) =>
        id === "lydie-preloads" && text !== null ? { textContent: text } : null,
    }) as unknown as Document;

  test("finds PowerSync's worker among the preloads", () => {
    const list = JSON.stringify([
      { href: "/assets/web-DHdvi9qz.js", rel: "modulepreload" },
      { href: "/assets/worker-CiGnyXq6.js", rel: "preload" },
      { href: "/assets/wa-sqlite-BOWjPlZf.js", rel: "preload" },
    ]);
    expect(databaseWorkerUrl(doc(list))).toBe("/assets/worker-CiGnyXq6.js");
  });

  test("null without the list or with a broken one", () => {
    expect(databaseWorkerUrl(doc(null))).toBeNull();
    expect(databaseWorkerUrl(doc("{"))).toBeNull();
    expect(databaseWorkerUrl(doc("[]"))).toBeNull();
  });
});
