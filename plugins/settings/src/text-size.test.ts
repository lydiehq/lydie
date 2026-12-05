import { describe, expect, it } from "bun:test";

import { FONT_SIZES } from "./preferences.ts";
import { stepTextSize } from "./text-size.ts";

describe("stepTextSize", () => {
  const sizes = [13, 14, 16, 20];

  it("steps to the neighbouring size", () => {
    expect(stepTextSize(14, 1, sizes)).toBe(16);
    expect(stepTextSize(16, -1, sizes)).toBe(14);
  });

  it("stays at the ends", () => {
    expect(stepTextSize(20, 1, sizes)).toBe(20);
    expect(stepTextSize(13, -1, sizes)).toBe(13);
  });

  it("steps from a size not in the list to the nearest one in that direction", () => {
    expect(stepTextSize(15, 1, sizes)).toBe(16);
    expect(stepTextSize(15, -1, sizes)).toBe(14);
    expect(stepTextSize(30, -1, sizes)).toBe(20);
    expect(stepTextSize(30, 1, sizes)).toBe(20);
    expect(stepTextSize(10, 1, sizes)).toBe(13);
    expect(stepTextSize(10, -1, sizes)).toBe(13);
  });

  it("uses the settings' sizes by default", () => {
    expect(stepTextSize(16, 1)).toBe(17);
    expect(stepTextSize(FONT_SIZES[0]!, -1)).toBe(FONT_SIZES[0]!);
  });
});
