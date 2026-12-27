import { describe, expect, test } from "bun:test";

import type { Host } from "@lydie/app";

import { bootReducer } from "./boot-state.ts";
import type { Boot } from "./boot-state.ts";

const loading: Boot = { state: "loading", label: "Opening", slow: false };
const host = {} as Host;

describe("bootReducer", () => {
  test("a tab that lost the lock stays lost when its boot finishes", () => {
    const lost = bootReducer(loading, { type: "lost" });
    expect(bootReducer(lost, { type: "ready", host })).toEqual({ state: "lost" });
    expect(bootReducer(lost, { type: "progress", label: "x" })).toEqual({ state: "lost" });
  });

  test("lost wins over a ready app", () => {
    const ready = bootReducer(loading, { type: "ready", host });
    expect(bootReducer(ready, { type: "lost" })).toEqual({ state: "lost" });
  });

  test("progress keeps the slow hint and only applies while loading", () => {
    const slow = bootReducer(loading, { type: "slow" });
    expect(bootReducer(slow, { type: "progress", label: "Moving" })).toEqual({
      state: "loading",
      label: "Moving",
      slow: true,
    });
    const ready = bootReducer(slow, { type: "ready", host });
    expect(bootReducer(ready, { type: "progress", label: "late" })).toBe(ready);
  });

  test("updating drops the slow hint and can fall back to an error", () => {
    const updating = bootReducer(bootReducer(loading, { type: "slow" }), { type: "updating" });
    expect(updating).toEqual({ state: "updating" });
    expect(bootReducer(updating, { type: "slow" })).toBe(updating);
    expect(bootReducer(updating, { type: "failed", error: 1 })).toEqual({
      state: "error",
      error: 1,
    });
  });
});
