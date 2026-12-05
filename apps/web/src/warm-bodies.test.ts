import { expect, test } from "bun:test";

import type { Backend, BackendStatus } from "@lydie/plugin-api";

import { warmBodies } from "./warm-bodies.ts";

function fakeBackend(status: Partial<BackendStatus>) {
  let current = status as BackendStatus;
  const listeners = new Set<() => void>();
  const asked: string[] = [];
  const backend = {
    info: { workspaceId: "w" },
    query: async (name: string) => {
      asked.push(name);
      return name === "doc.children" ? [{ id: "a" }, { id: "b" }] : [{ id: "b" }, { id: "c" }];
    },
    status: {
      get: () => current,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as Pick<Backend, "info" | "query" | "status">;
  return {
    backend,
    asked,
    listeners,
    set(next: Partial<BackendStatus>) {
      current = next as BackendStatus;
      for (const listener of [...listeners]) listener();
    },
  };
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await settle(5);
  }
}

test("waits for the first sync, then fetches the top level and recent pages one at a time", async () => {
  const fake = fakeBackend({ sync: "connecting", awaitingFirstSync: true });
  const warmed: string[] = [];
  const release: (() => void)[] = [];
  const collab = {
    warm(id: string) {
      warmed.push(id);
      // "b" is on the device already.
      if (id === "b") return;
      return new Promise<void>((resolve) => release.push(resolve));
    },
  };
  warmBodies(fake.backend, collab);
  // Proves nothing is asked before the first sync; nothing to wait for.
  await settle(20);
  expect(fake.asked).toEqual([]);

  fake.set({ sync: "synced", awaitingFirstSync: false });
  expect(fake.listeners.size).toBe(0);
  await until(() => warmed.length > 0);
  expect(warmed).toEqual(["a"]);
  release.shift()!();
  await until(() => warmed.length === 3);
  // Each page once, in order; the one already here does not hold up the next.
  expect(warmed).toEqual(["a", "b", "c"]);
});

test("a page that does not arrive is given up on, and stopping ends the run", async () => {
  const fake = fakeBackend({ sync: "synced" });
  const warmed: string[] = [];
  let stop = () => {};
  const collab = {
    warm(id: string) {
      warmed.push(id);
      // Stopped while "b" is pending, so the run cannot have moved past it yet.
      if (id === "b") stop();
      return new Promise<void>(() => {});
    },
  };
  stop = warmBodies(fake.backend, collab, { waitMs: 30 });
  await until(() => warmed.length === 2);
  expect(warmed).toEqual(["a", "b"]);
  // Longer than waitMs: proves "c" is never started.
  await settle(60);
  expect(warmed).toEqual(["a", "b"]);
});
