import { expect, test } from "bun:test";

import { Slots } from "./slots.ts";

type Host = { key: string; n: number; closed: boolean };

function pool(overrides: { open?: (key: string, n: number) => Promise<Host> } = {}) {
  let opened = 0;
  const live = new Set<Host>();
  const closes: { host: Host; finish: () => void }[] = [];
  let holdCloses = false;
  const slots = new Slots<Host>({
    open: async (key) => {
      const n = ++opened;
      const host = overrides.open ? await overrides.open(key, n) : { key, n, closed: false };
      live.add(host);
      return host;
    },
    close: async (_, host) => {
      if (holdCloses) {
        const { promise, resolve } = Promise.withResolvers<void>();
        closes.push({ host, finish: resolve });
        await promise;
      }
      host.closed = true;
      live.delete(host);
    },
  });
  return {
    slots,
    live,
    closes,
    holdCloses: () => (holdCloses = true),
    opened: () => opened,
  };
}

test("one host per key, shared by holders, closed with the last one", async () => {
  const { slots, live } = pool();
  const a = await slots.acquire("f", "w1");
  expect(await slots.acquire("f", "w2")).toBe(a);
  await slots.release("w1");
  expect(a.closed).toBe(false);
  await slots.release("w2");
  expect(a.closed).toBe(true);
  expect(live.size).toBe(0);
  expect(slots.busy()).toBe(false);
});

test("reopening a key while it closes waits for the close: never two hosts at once", async () => {
  const { slots, live, closes, holdCloses } = pool();
  holdCloses();
  const first = await slots.acquire("f", "w1");
  const released = slots.release("w1");
  await Bun.sleep(0);
  expect(closes).toHaveLength(1);
  let second: Host | null = null;
  const reopening = slots.acquire("f", "w2").then((host) => (second = host));
  await Bun.sleep(0);
  expect(second).toBeNull();
  expect(live.size).toBe(1);
  closes[0]!.finish();
  await released;
  await reopening;
  expect(first.closed).toBe(true);
  expect(second!.closed).toBe(false);
  expect(live.size).toBe(1);
});

test("a failed open is dropped, and the next request opens it again", async () => {
  const { slots, opened } = pool({
    open: async (key, n) => {
      if (n === 1) throw new Error("locked");
      return { key, n, closed: false };
    },
  });
  await expect(slots.acquire("f", "w1")).rejects.toThrow("locked");
  expect(slots.busy()).toBe(false);
  const host = await slots.acquire("f", "w1");
  expect(host.n).toBe(2);
  expect(opened()).toBe(2);
});

test("a late failure of an old open leaves the newer slot alone", async () => {
  const gate = Promise.withResolvers<void>();
  const { slots } = pool({
    open: async (key, n) => {
      if (n === 1) {
        await gate.promise;
        throw new Error("too late");
      }
      return { key, n, closed: false };
    },
  });
  const failing = slots.acquire("f", "w1").catch(() => null);
  // The only holder lets go while it opens, then another window asks again.
  const released = slots.release("w1");
  const next = slots.acquire("f", "w2");
  gate.resolve();
  await failing;
  await released;
  const host = await next;
  expect(host.n).toBe(2);
  expect(slots.current("f")).toBe(host);
});

test("a holder that moves to another key releases the first", async () => {
  const { slots } = pool();
  const a = await slots.acquire("a", "w1");
  await slots.acquire("b", "w1");
  await Bun.sleep(0);
  expect(a.closed).toBe(true);
  expect(slots.keys()).toEqual(["b"]);
});

test("closeAll waits for every close and refuses new holders", async () => {
  const { slots, live, closes, holdCloses } = pool();
  holdCloses();
  await slots.acquire("a", "w1");
  await slots.acquire("b", "w2");
  const releasing = slots.release("w1");
  let done = false;
  const closing = slots.closeAll().then(() => (done = true));
  await Bun.sleep(0);
  expect(done).toBe(false);
  await expect(slots.acquire("c", "w3")).rejects.toThrow(/quitting/);
  for (const close of closes) close.finish();
  await releasing;
  await closing;
  expect(live.size).toBe(0);
  expect(slots.busy()).toBe(false);
});
