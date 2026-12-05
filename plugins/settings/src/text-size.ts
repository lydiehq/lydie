import type { AppApi } from "@lydie/plugin-api";

import { DEFAULTS, FONT_SIZES, PREFS } from "./preferences.ts";

// The next size up (1) or down (-1) in `sizes`, which is sorted; the same size at either end. A
// size that is not in the list steps to the nearest one in that direction.
export function stepTextSize(
  current: number,
  direction: 1 | -1,
  sizes: readonly number[] = FONT_SIZES,
): number {
  if (direction === 1) return sizes.find((size) => size > current) ?? sizes.at(-1) ?? current;
  return sizes.findLast((size) => size < current) ?? sizes[0] ?? current;
}

export function changeTextSize(app: AppApi, direction: 1 | -1 | 0): void {
  if (direction === 0) {
    app.storage.set(PREFS.fontSize, DEFAULTS.fontSize);
    return;
  }
  const current = app.storage.get<number>(PREFS.fontSize) ?? DEFAULTS.fontSize;
  app.storage.set(PREFS.fontSize, stepTextSize(current, direction));
}
