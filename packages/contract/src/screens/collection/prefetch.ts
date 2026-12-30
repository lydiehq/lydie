import { timeout } from "../screen.ts";

// Longer than the rows of a flick take to pass.
const REST_MS = 250;

export type RowPrefetch = {
  // The pages on screen now, first the likeliest to be opened.
  show(ids: readonly string[]): void;
  close(): void;
};

// Has the text of the rows on screen fetched once the scroll rests: a workspace fetches only so many.
export function createRowPrefetch(
  fetch: (ids: readonly string[]) => void,
  wait = timeout,
): RowPrefetch {
  let shown = "";
  let cancel = () => {};
  return {
    show(ids) {
      const next = ids.join();
      if (next === shown) return;
      shown = next;
      cancel();
      cancel = ids.length > 0 ? wait(REST_MS, () => fetch(ids)) : () => {};
    },
    close: () => cancel(),
  };
}
