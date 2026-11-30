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

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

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
  await settle();
  expect(fake.asked).toEqual([]);

  fake.set({ sync: "synced", awaitingFirstSync: false });
  expect(fake.listeners.size).toBe(0);
  await settle();
  expect(warmed).toEqual(["a"]);
  release.shift()!();
  await settle();
  // Each page once, in order; the one already here does not hold up the next.
  expect(warmed).toEqual(["a", "b", "c"]);
});

test("a page that does not arrive is given up on, and stopping ends the run", async () => {
  const fake = fakeBackend({ sync: "synced" });
  const warmed: string[] = [];
  const collab = {
    warm(id: string) {
      warmed.push(id);
      return new Promise<void>(() => {});
    },
  };
  const stop = warmBodies(fake.backend, collab, { waitMs: 30 });
  await settle(50);
  expect(warmed).toEqual(["a", "b"]);
  stop();
  await settle(60);
  expect(warmed).toEqual(["a", "b"]);
});
