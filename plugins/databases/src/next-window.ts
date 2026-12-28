import { useEffect } from "react";

import type { DataWindow } from "./view-model.ts";

// Moves from the window asked for to the one wanted, once per frame. Groups of an old result can want
// another window, whose own old result wants the first: followed within a render, or commit by commit,
// that never ends. Live queries tell of a change once per frame too.
export function useNextWindow(
  asked: DataWindow,
  { offset, limit }: DataWindow,
  move: (next: DataWindow) => void,
) {
  useEffect(() => {
    if (asked.offset === offset && asked.limit === limit) return;
    const frame = requestAnimationFrame(() => move({ offset, limit }));
    return () => cancelAnimationFrame(frame);
  }, [asked, offset, limit, move]);
}
