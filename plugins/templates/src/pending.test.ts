import { describe, expect, it } from "bun:test";

import type { PluginStorage } from "@lydie/plugin-api";

import { clearPending, PENDING_MS, readPending, writePending } from "./pending.ts";

function memory(): PluginStorage {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string) => (values.get(key) as T) ?? null,
    set: (key, value) => (value === null ? values.delete(key) : values.set(key, value)),
  };
}

describe("pending template", () => {
  it("is kept for a while, then forgotten", () => {
    const storage = memory();
    writePending(storage, { slug: "reading-list", target: "w1" }, 1_000);
    expect(readPending(storage, 2_000)).toEqual({ slug: "reading-list", target: "w1", at: 1_000 });
    expect(readPending(storage, 1_000 + PENDING_MS + 1)).toBeNull();
    expect(readPending(storage, 2_000)).toBeNull();
  });

  it("is cleared", () => {
    const storage = memory();
    writePending(storage, { slug: "reading-list" });
    clearPending(storage);
    expect(readPending(storage)).toBeNull();
  });
});
