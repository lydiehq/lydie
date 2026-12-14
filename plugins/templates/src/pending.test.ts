import { describe, expect, it } from "bun:test";

import type { PluginStorage } from "@lydie/plugin-api";

import { clearPending, PENDING_MS, readPending, resumeOf, writePending } from "./pending.ts";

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

describe("a request found by a window", () => {
  const at = 0;
  it.each([
    ["for this workspace: added", { slug: "s", at, target: "w1" }, "w1", true, "install"],
    [
      "for another workspace: left for its window",
      { slug: "s", at, target: "w2" },
      "w1",
      true,
      "leave",
    ],
    ["after the sign-in it waited for: the dialog", { slug: "s", at }, "w1", true, "dialog"],
    ["whose sign-in was given up: forgotten", { slug: "s", at }, "w1", false, "drop"],
  ] as const)("%s", (_name, pending, here, signedIn, expected) => {
    expect(resumeOf(pending, here, signedIn)).toBe(expected);
  });
});
