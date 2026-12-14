import { describe, expect, test } from "bun:test";

import { reloadForNewerBuild } from "./newer-build.ts";

function page(storage: Map<string, string>, now: number) {
  const reloads: number[] = [];
  const options = {
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    now: () => now,
    update: async () => {},
    reload: () => reloads.push(now),
  };
  return { options, reloads };
}

describe("reloadForNewerBuild", () => {
  test("a reload that comes back on the older build does not reload again", async () => {
    const storage = new Map<string, string>();
    const first = page(storage, 1_000);
    expect(await reloadForNewerBuild(first.options)).toBe(true);
    const second = page(storage, 3_000);
    expect(await reloadForNewerBuild(second.options)).toBe(false);
    expect(second.reloads).toEqual([]);
    const pressed = page(storage, 5_000);
    expect(await reloadForNewerBuild({ ...pressed.options, force: true })).toBe(true);
  });

  test("a later deploy in the same tab reloads by itself again", async () => {
    const storage = new Map<string, string>();
    await reloadForNewerBuild(page(storage, 1_000).options);
    const later = page(storage, 1_000 + 10 * 60_000);
    expect(await reloadForNewerBuild(later.options)).toBe(true);
    expect(later.reloads).toHaveLength(1);
  });
});
