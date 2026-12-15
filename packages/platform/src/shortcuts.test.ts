import { describe, expect, it } from "bun:test";

import { isAccelerator } from "./shortcuts.ts";

describe("global shortcuts", () => {
  it("accepts Electron accelerators with at least one modifier", () => {
    for (const ok of [
      "CommandOrControl+Shift+Space",
      "Alt+F4",
      "Ctrl+/",
      "Shift+Plus",
      "Super+K",
    ]) {
      expect(isAccelerator(ok)).toBe(true);
    }
    for (const bad of [
      "",
      "Space",
      "Ctrl+Ctrl+A",
      "Foo+A",
      "Ctrl+",
      "Ctrl+Shift",
      "a".repeat(101),
    ]) {
      expect(isAccelerator(bad)).toBe(false);
    }
  });
});
