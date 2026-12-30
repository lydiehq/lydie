import { afterEach, expect, test } from "bun:test";

import * as Y from "yjs";

import { waitFor } from "../../test/wait.ts";
import { createCollab } from "../collab/collab.ts";
import { createMemoryYjsPersistence } from "../collab/persistence.ts";
import { createPrefetch } from "./prefetch.ts";
import type { Prefetch, PrefetchLimits } from "./prefetch.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const copy = (length: number) => {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "x".repeat(length));
  return Y.encodeStateAsUpdate(doc);
};

// The real pool, with a disk that has a page when the test says so in place of a server.
function pool(limits: Partial<PrefetchLimits> = {}, stored: string[] = []) {
  const memory = createMemoryYjsPersistence();
  const arrivals = new Map<string, () => void>();
  const asked: string[] = [];
  let busy = false;
  const collab = createCollab({
    persistence: {
      ...memory,
      load(id) {
        asked.push(id);
        return new Promise((resolve) => arrivals.set(id, () => resolve([copy(1000)])));
      },
    },
    token: () => Promise.reject(new Error("No server")),
    gate: () => new Promise(() => {}),
  });
  const prefetch: Prefetch = createPrefetch({
    collab,
    stored: async () => stored,
    isBusy: () => busy,
    limits,
  });
  cleanups.push(async () => {
    prefetch.close();
    for (const arrive of arrivals.values()) arrive();
    await collab.close();
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  return {
    collab,
    prefetch,
    asked,
    settle,
    setBusy: (next: boolean) => (busy = next),
    async arrive(id: string) {
      arrivals.get(id)!();
      await settle();
    },
  };
}

const ids = (count: number) => Array.from({ length: count }, () => crypto.randomUUID() as string);

test("a few pages at a time, the ones asked for last first, and none that is here", async () => {
  const [here, a, b, c, urgent] = ids(5) as [string, string, string, string, string];
  const { prefetch, asked, arrive, settle } = pool({ concurrency: 2 }, [here]);
  prefetch.add([here, a, b, c]);
  await settle();
  expect(asked).toEqual([a, b]);
  prefetch.add([urgent, a]);
  await arrive(a);
  expect(asked).toEqual([a, b, urgent]);
  await arrive(b);
  expect(asked).toEqual([a, b, urgent, c]);
});

test("it stops at its limits of pages and of bytes, which a pressed page is not held to", async () => {
  for (const limits of [{ pages: 1 }, { bytes: 500 }]) {
    const [a, b] = ids(2) as [string, string];
    const { prefetch, asked, arrive, settle } = pool({ concurrency: 1, ...limits });
    prefetch.add([a, b]);
    await settle();
    await arrive(a);
    expect(asked).toEqual([a]);
    prefetch.prepare(b);
    expect(asked).toEqual([a, b]);
  }
});

test("nothing starts while a page someone opened is on its way, or in the background", async () => {
  const [a, b] = ids(2) as [string, string];
  const { prefetch, asked, arrive, settle, setBusy } = pool({ concurrency: 1 });
  setBusy(true);
  prefetch.add([a, b]);
  await settle();
  expect(asked).toEqual([]);
  setBusy(false);
  prefetch.next();
  expect(asked).toEqual([a]);
  prefetch.pause();
  await arrive(a);
  expect(asked).toEqual([a]);
  prefetch.resume();
  expect(asked).toEqual([a, b]);
});

test("a page that did not come is not waited for, and can be asked for again", async () => {
  const [a, b] = ids(2) as [string, string];
  const { collab, prefetch, asked, settle } = pool({ concurrency: 1, waitMs: 30 });
  prefetch.add([a, b]);
  await waitFor(() => asked.length === 2, { timeoutMs: 1_000, what: "the second page" });
  // Closing waits for the disk, so the entry is still there; what matters is that it was asked for.
  expect(collab.status.get().documents[a]).toBeDefined();
  await waitFor(() => collab.status.get().documents[b] !== undefined, {
    timeoutMs: 1_000,
    what: "the second",
  });
  await settle();
  prefetch.add([a]);
  await waitFor(() => asked.length === 3, { timeoutMs: 1_000, what: "the first again" });
});
